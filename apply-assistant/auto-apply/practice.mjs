// Three rounds of apply.ts in the real image, on FAKE careers sites with a stub of both servers:
// one application sent, one held, one cut off by the connection. Nothing real is contacted.
// The deploy runs it before the new image is used:
//   docker run --rm --init --shm-size 1g auto-apply xvfb-run -a node apply-assistant/auto-apply/practice.mjs
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = mkdtempSync("/tmp/practice-");
const page = (body, script = "") => `<!doctype html><title>Careers</title>${body}<script>${script}</script>`;
const form = (extra = "") =>
  page(
    `<h1>Apply</h1><form id="f"><p><label for="name">Full name</label><input id="name"></p><p><label for="email">Email</label><input id="email" type="email"></p>${extra}<button type="submit">Submit application</button></form>`,
    `document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); fetch("/hit?name=" + encodeURIComponent(document.getElementById("name").value)).then(() => { document.body.innerHTML = "<h1>Thank you for applying</h1>"; }); });`,
  );
const PAY = `<p><label for="pay">Expected salary</label><input id="pay" required></p>`;
const SITES = { good: form(`<p><label for="city">City</label><input id="city"></p>`), pay: form(PAY), cut: form(PAY), board: "" };
const queue = Object.keys(SITES).map((jobId, i) => ({
  jobId, title: "Engineer", employer: jobId, score: 90 - i, jobUrl: `https://careers.${jobId}.example:8443/job`, applicationLink: null, plan: null, target: { status: "none" },
}));
const hits = [];
const opened = [];
const attempts = new Map();
let on = true;
let online = true;

const key = path.join(dir, "key.pem");
const cert = path.join(dir, "cert.pem");
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=careers.example", "-keyout", key, "-out", cert], { stdio: "ignore" });
const sites = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
  const url = new URL(req.url, `https://${req.headers.host}`);
  const id = url.hostname.split(".")[1];
  if (url.pathname === "/hit") return hits.push({ id, name: url.searchParams.get("name") }), res.end();
  if (url.pathname === "/job") opened.push(id);
  // A link that ends on a job board.
  if (id === "board") return res.writeHead(302, { location: "https://www.linkedin.com:8443/jobs" }), res.end();
  // The connection goes away while this job is being filled.
  if (id === "cut") online = false;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(url.pathname === "/job" ? SITES[id] : "");
});
const read = async (req) => {
  let text = "";
  for await (const part of req) text += part;
  return text ? JSON.parse(text) : {};
};
const stub = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://stub");
  const body = await read(req);
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
  const ok = (data) => (res.writeHead(200, { "content-type": "application/json", ...cors }), res.end(JSON.stringify({ ok: true, data })));
  if (url.pathname === "/ip") return online ? res.end("ip=192.0.2.7\n") : req.socket.destroy();
  if (req.method === "OPTIONS") return ok({});
  if (req.headers.authorization !== "Bearer practice") return res.writeHead(401, cors), res.end("{}");
  if (url.pathname === "/api/automation") return ok({ autoApply: { enabled: on } });
  if (url.pathname === "/api/llm-auth/claude/pace") return ok({ usage: { fiveHour: { usedPercent: 10 }, weekly: { usedPercent: 10 } } });
  if (url.pathname === "/api/jobs") return ok({ jobs: [] });
  if (url.pathname === "/queue") return ok(queue);
  if (url.pathname === "/attempts") return ok([...attempts.values()]);
  const job = /^\/jobs\/(\w+)\/attempt$/.exec(url.pathname)?.[1];
  if (job && req.method === "DELETE") return attempts.delete(job), ok({});
  if (job) return attempts.set(job, { jobId: job, updatedAt: new Date().toISOString(), ...body }), ok({});
  if (/^\/plans\/\w+\/page$/.test(url.pathname))
    return ok({
      schemaHash: "x", jobCountry: null, summary: {}, add: [],
      entries: body.fields.map((f) => {
        const value = { "Full name": "Testy", Email: "testy@example.com", City: "Testville" }[f.label] ?? null;
        return { ref: f.ref, label: f.label, section: "main", type: "text", required: true, actionClass: "auto", status: value ? "fill" : "needs-you", value, optionValues: null, source: "bank:stub", ...(value ? {} : { reason: "No saved answer" }) };
      }),
    });
  if (url.pathname === "/runs" && req.method === "POST") return ok({ id: `run-${Date.now()}` });
  if (/\/cost$/.test(url.pathname)) return ok({ cost: 0, calls: 0, unpriced: 0 });
  return ok(req.method === "GET" ? [] : {});
});
await new Promise((r) => sites.listen(8443, "127.0.0.1", r));
await new Promise((r) => stub.listen(8080, "127.0.0.1", r));

const here = path.dirname(fileURLToPath(import.meta.url));
const at = (name) => path.join(dir, name);
/** Somewhere it's noon now, so it runs at any hour. */
const ahead = 12 - new Date().getUTCHours();
const zone = `Etc/GMT${ahead > 0 ? "-" : "+"}${Math.abs(ahead)}`;
const round = () =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, ["--no-warnings", path.join(here, "apply.ts")], {
      env: {
        ...process.env, TZ: zone, TOKEN: "practice", OWN_IP: "198.51.100.1", JOB_OPS_URL: "http://127.0.0.1:8080", SERVER_URL: "http://127.0.0.1:8080", IP_URL: "http://127.0.0.1:8080/ip", STATE_DIR: at("state"), JOB_MINUTES: "5",
        CHROMIUM_ARGS: "--no-sandbox --ignore-certificate-errors --host-resolver-rules=MAP *.example 127.0.0.1, MAP *.linkedin.com 127.0.0.1",
      },
    });
    let out = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => { out += d; });
    child.on("close", (code) => resolve({ code, out }));
  });

let failed = 0;
const check = (name, pass, detail) => {
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${pass ? "" : `: ${JSON.stringify(detail)}`}`);
  if (!pass) failed++;
};
on = false;
const off = await round();
check("switched off: nothing is opened", off.code === 0 && /Switched off/.test(off.out) && !attempts.size, off);
on = true;
online = false;
const gone = await round();
check("no connection: nothing is opened, the jobs stay", gone.code === 0 && /Waiting for the exit/.test(gone.out) && !attempts.size, gone);
online = true;
const sent = await round();
check("the best job is filled and sent, once", sent.code === 0 && attempts.get("good")?.status === "submitted" && hits.length === 1 && hits[0]?.name === "Testy", { sent, hits, attempts: [...attempts] });
const held = await round();
check("a question with no answer is held, nothing sent", attempts.get("pay")?.status === "held" && /salary/i.test(attempts.get("pay").reason) && hits.length === 1, { held, attempts: [...attempts] });
const cut = await round();
check("cut off by the connection: not held, tried again later", /offline: cut/.test(cut.out) && !attempts.has("cut") && hits.length === 1, { cut, attempts: [...attempts] });
online = true;
// The cut off one comes first again, until it has had its tries.
queue.splice(queue.findIndex((j) => j.jobId === "cut"), 1);
const board = await round();
check("a link that ends on a job board is held there", /LinkedIn or a job board/.test(attempts.get("board")?.reason ?? ""), { board, attempts: [...attempts] });
check("no tab of an earlier round comes back", opened.join() === "good,pay,cut,board", opened);
console.log(failed ? `${failed} failed` : "All passed");
process.exit(failed ? 1 : 0);
