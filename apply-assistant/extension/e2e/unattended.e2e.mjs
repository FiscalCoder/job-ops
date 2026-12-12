// Unattended autopilot through the built extension, on FAKE careers sites: it signs up, reads
// emailed links and codes (from a stub), and submits; it holds what would need you, and never
// clicks Submit twice. The apply-assistant server is a stub. Nothing real is contacted.
//   npm run build && node e2e/unattended.e2e.mjs
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const extensionDir = fileURLToPath(new URL("../.output/chrome-mv3", import.meta.url));
const SERVER_HOST = "apply.hueint.com";
const PASSWORD = "Xk7!mPq2@vRt9$Lw";
const at = (id, p = "/job") => `https://careers.${id}.example:8443${p}`;

const IDS = ["code", "signup", "silent", "captcha", "salary", "unsure", "exists", "refused", "closed", "dead", "sentbefore", "notasked"];
const JOBS = IDS.map((jobId, i) => ({
  jobId,
  score: 99 - i,
  jobUrl: jobId === "dead" ? "https://careers.dead.invalid/job" : at(jobId),
  title: `Engineer ${jobId}`,
  employer: jobId,
  applicationLink: null,
  plan: null,
  target: { status: "none" },
}));

/** What each site was told, as its own server would see it. */
const hits = [];
const hit = (what) => `fetch("/hit?what=${what}")`;
const page = (body, script = "") =>
  `<!doctype html><html><head><title>Careers</title></head><body>${body}<script>${script}</script></body></html>`;
const FIELDS = `<p><label for="name">Full name</label><input id="name" name="name"></p>
<p><label for="email">Email</label><input id="email" type="email" name="email"></p>
<p><label for="phone">Phone</label><input id="phone" name="phone"></p>`;
const form = (extra, onSubmit) =>
  page(
    `<h1>Apply</h1><form id="f">${FIELDS}${extra}<button type="submit">Submit application</button></form>`,
    `document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); ${hit("submit")}; ${onSubmit} });`,
  );
const THANKS = `document.body.innerHTML = "<h1>Thank you for applying</h1>";`;
const jobPage = (to) => page(`<h1>Engineer</h1><p>Build things.</p><a href="${to}"><button>Apply now</button></a>`);

const SIGNUP = page(
  `<h1>Create Account</h1><div id="say" role="alert"></div><form id="f">
   <label>Email Address <input type="email" name="email"></label>
   <label>Password <input type="password" name="p1"></label>
   <label>Verify New Password <input type="password" name="p2"></label>
   <label><input type="checkbox" name="terms" required> I agree to the privacy terms</label>
   <label><input type="checkbox" name="news"> Send me marketing emails</label>
   <button type="submit">Create Account</button></form><button id="in">Sign In</button>`,
  `document.getElementById("in").onclick = () => { location.href = "/signin"; };
   document.getElementById("f").addEventListener("submit", (e) => {
     e.preventDefault();
     const d = Object.fromEntries(new FormData(e.target));
     fetch("/hit?what=signup&data=" + encodeURIComponent(JSON.stringify(d)));
     if (location.host.includes("exists")) document.getElementById("say").textContent = "An account already exists for this email";
     else document.body.innerHTML = "<h1>Check your inbox</h1><p>We sent you an email to verify your account.</p>";
   });`,
);
const SIGNIN = page(
  `<h1>Sign in to apply</h1><div id="say" role="alert"></div><form id="f">
   <label>Email Address <input type="email" name="email"></label>
   <label>Password <input type="password" name="p1"></label>
   <button type="submit">Sign In</button></form><button id="up">Create Account</button>`,
  `document.getElementById("up").onclick = () => { location.href = "/signup"; };
   document.getElementById("f").addEventListener("submit", async (e) => {
     e.preventDefault();
     const d = Object.fromEntries(new FormData(e.target));
     await fetch("/hit?what=signin&data=" + encodeURIComponent(JSON.stringify(d)));
     if (location.host.includes("exists")) document.getElementById("say").textContent = "Wrong email or password";
     else location.href = "/form";
   });`,
);
const CODE = `document.body.innerHTML = '<h1>Security code</h1><p>We sent a security code to your email.</p>' +
  '<div id="say" role="alert"></div>' + [1,2,3,4,5,6].map((n) => '<input maxlength="1" aria-label="Security code digit ' + n + '">').join("") +
  '<button id="go">Submit application</button>';
  document.querySelectorAll("input").forEach((i) => i.addEventListener("input", () => i.nextElementSibling?.focus()));
  document.getElementById("go").onclick = () => {
    const code = [...document.querySelectorAll("input")].map((i) => i.value).join("");
    fetch("/hit?what=code-" + code);
    if (code === "481920") { ${THANKS} } else document.getElementById("say").textContent = "Wrong code";
  };`;

const SITES = {
  [at("code")]: jobPage("/form"),
  [at("code", "/form")]: form("", CODE),
  [at("signup")]: jobPage("/signin"),
  [at("signup", "/signin")]: SIGNIN,
  [at("signup", "/signup")]: SIGNUP,
  [at("signup", "/verify?t=1")]: page("<h1>Verified</h1>", hit("verified")),
  // Two pages: Next, then Submit.
  [at("signup", "/form")]: page(
    `<h1>About you</h1><form id="f">${FIELDS}<button type="submit">Save and Continue</button></form>`,
    `document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); ${hit("next")}; location.href = "/form2"; });`,
  ),
  [at("signup", "/form2")]: form("", THANKS),
  [at("silent")]: form("", ""),
  [at("captcha")]: form(
    `<iframe src="https://www.recaptcha.example:8443/recaptcha/anchor" width="304" height="78"></iframe>`,
    THANKS,
  ),
  [at("salary")]: form(`<p><label for="pay">Expected salary</label><input id="pay" name="pay" required></p>`, THANKS),
  [at("unsure")]: form(`<p><label for="team">Team size led</label><input id="team" name="team"></p>`, THANKS),
  [at("exists")]: jobPage("/signup"),
  [at("exists", "/signup")]: SIGNUP,
  [at("exists", "/signin")]: SIGNIN,
  [at("refused")]: form(`<div id="say" role="alert"></div>`, `document.getElementById("say").textContent = "Phone is not valid";`),
  [at("closed")]: page("<h1>Sorry, this job is no longer available</h1>"),
  [at("sentbefore")]: form("", THANKS),
  [at("notasked")]: form("", THANKS),
  "https://www.recaptcha.example:8443/recaptcha/anchor": page("I'm not a robot"),
};

const VALUES = { "Full name": "Testy", Email: "testy@example.com", Phone: "9876543210" };
const attempts = new Map([["sentbefore", { jobId: "sentbefore", runId: "old", status: "sending", reason: "", updatedAt: "" }]]);
const history = [];
const accounts = new Map();
const expired = [];
const ended = [];
const trail = [];
const takeovers = [];
const ok = (route, data) =>
  route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data }) });

let runs = 0;
function stubServer(route, url) {
  const req = route.request();
  const body = () => req.postDataJSON();
  if (url.pathname === "/queue") return ok(route, JOBS.filter((j) => !expired.includes(j.jobId)));
  if (url.pathname === "/attempts") return ok(route, [...attempts.values()]);
  const job = /^\/jobs\/(\w+)\/([\w/]+)$/.exec(url.pathname);
  if (job) {
    const [, id, what] = job;
    if (what === "expire") return expired.push(id), ok(route, {});
    if (what === "attempt") {
      const saved = attempts.get(id);
      const next = { jobId: id, updatedAt: "", ...body() };
      if (saved && saved.status !== "held" && saved.runId !== next.runId)
        return route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ ok: false, error: { code: "MAYBE_SENT", message: "maybe sent" } }) });
      attempts.set(id, next);
      history.push({ ...next, submits: submits(id) });
      return ok(route, {});
    }
    const host = body().host;
    if (what === "account") {
      if (!accounts.has(host)) accounts.set(host, { host, email: "testy@example.com", password: PASSWORD, ready: false });
      return ok(route, accounts.get(host));
    }
    if (what === "account/ready") return accounts.set(host, { ...accounts.get(host), ready: true }), ok(route, {});
    if (what === "verification")
      return ok(route, {
        code: host.includes("code") ? "481920" : null,
        link: host.includes("signup") ? at("signup", "/verify?t=1") : null,
      });
  }
  if (/\/operate$/.test(url.pathname)) return takeovers.push(url.pathname), route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false, error: { code: "NO_KEY", message: "no key" } }) });
  if (/^\/plans\/\w+\/navigate$/.test(url.pathname)) return ok(route, { action: "stuck", ref: "", why: "stub", cost: 0, spent: 0 });
  if (/^\/plans\/\w+\/page$/.test(url.pathname))
    return ok(route, {
      schemaHash: "x", jobCountry: null, summary: {}, add: [],
      entries: body().fields.map((f) => {
        const pay = f.label.startsWith("Expected salary");
        const unsure = f.label.startsWith("Team size");
        const value = unsure ? "12" : (VALUES[f.label] ?? null);
        return {
          ref: f.ref, label: f.label, section: "main", type: "text", required: true, actionClass: "auto",
          status: pay ? "needs-you" : value ? "fill" : "skip", value, optionValues: null, source: unsure ? "claude:haiku draft" : "bank:stub",
          ...(pay ? { reason: "No saved answer" } : {}),
          ...(unsure ? { check: "Not in your resume or saved answers: 12" } : {}),
        };
      }),
    });
  if (url.pathname.startsWith("/trace") && req.method() === "POST") return trail.push(...(body()?.events ?? [])), ok(route, {});
  if (url.pathname === "/runs" && req.method() === "POST") return ok(route, { id: `run-${++runs}` });
  const done = /^\/runs\/([\w-]+)\/complete$/.exec(url.pathname);
  if (done) return ended.push(body().outcome), ok(route, {});
  if (/\/cost$/.test(url.pathname)) return ok(route, { cost: 0, calls: 0, unpriced: 0 });
  return ok(route, req.method() === "GET" ? [] : {});
}
const at_ = (id) => hits.filter((h) => h.host.includes(`.${id}.`));
const submits = (id) => at_(id).filter((h) => h.what === "submit").length;

const profile = mkdtempSync(path.join(tmpdir(), "copilot-un-"));
const keyFile = path.join(profile, "key.pem");
const certFile = path.join(profile, "cert.pem");
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=careers.example", "-keyout", keyFile, "-out", certFile], { stdio: "ignore" });
const opened = new Set();
const sites = https.createServer({ key: readFileSync(keyFile), cert: readFileSync(certFile) }, (req, res) => {
  const url = new URL(req.url, `https://${req.headers.host}`);
  if (url.pathname === "/hit") {
    hits.push({ host: req.headers.host, what: url.searchParams.get("what"), data: JSON.parse(url.searchParams.get("data") ?? "null") });
    return res.end();
  }
  if (url.pathname !== "/favicon.ico") opened.add(url.hostname);
  const body = SITES[url.href];
  res.writeHead(body ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
  res.end(body ?? "<h1>Not here</h1>");
});
await new Promise((resolve) => sites.listen(8443, "127.0.0.1", resolve));
const context = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: true,
  viewport: { width: 1280, height: 900 },
  ignoreHTTPSErrors: true,
  args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`, "--host-resolver-rules=MAP *.example 127.0.0.1", "--ignore-certificate-errors"],
});
const failures = [];
const check = (name, pass, detail = "") => {
  console.log(`${pass ? "PASS" : "FAIL"} ${name}${pass || !detail ? "" : `: ${detail}`}`);
  if (!pass) failures.push(name);
};
let panel;
try {
  await context.route(`https://${SERVER_HOST}/**`, (route) => stubServer(route, new URL(route.request().url())));
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  await worker.evaluate(() => chrome.storage.local.set({ token: "stub-token", username: "testy" }));
  panel = await context.newPage();
  const errors = [];
  panel.on("pageerror", (e) => errors.push(String(e)));
  const only = IDS.filter((id) => id !== "notasked").join(",");
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/sidepanel.html?unattended=${only}`);
  await panel.getByText("Autopilot finished", { exact: false }).waitFor({ timeout: 900_000 });
  await new Promise((r) => setTimeout(r, 1_500));

  const status = (id) => attempts.get(id)?.status ?? "none";
  const why = (id) => attempts.get(id)?.reason ?? "";
  const about = (id) => JSON.stringify({ attempt: attempts.get(id), hits: at_(id) });
  check("an emailed code asked for after Submit is entered, and the application confirmed", status("code") === "submitted" && submits("code") === 1 && at_("code").some((h) => h.what === "code-481920"), about("code"));
  const made = at_("signup").find((h) => h.what === "signup")?.data;
  check("signs up with your email and the site's own password", made?.email === "testy@example.com" && made.p1 === PASSWORD && made.p2 === PASSWORD, JSON.stringify(made));
  check("agrees to the site's terms, never to marketing", made?.terms === "on" && made.news === undefined, JSON.stringify(made));
  check("opens the emailed link, signs in, and goes through both pages to the confirmation", ["verified", "signin", "next", "submit"].every((w) => at_("signup").filter((h) => h.what === w).length === 1) && status("signup") === "submitted", about("signup"));
  check("the account is kept as working", accounts.get("careers.signup.example")?.ready === true);
  check("no confirmation: Submit clicked once, never again, and reported unconfirmed", submits("silent") === 1 && status("silent") === "unconfirmed", about("silent"));
  check("a captcha: held, nothing sent", submits("captcha") === 0 && status("captcha") === "held" && /captcha/i.test(why("captcha")), about("captcha"));
  check("no saved salary: held, nothing sent, Claude not asked", submits("salary") === 0 && status("salary") === "held" && /salary/i.test(why("salary")) && takeovers.length === 0, about("salary") + takeovers);
  check("an unverified claim in a draft: held, nothing sent", submits("unsure") === 0 && status("unsure") === "held", about("unsure"));
  check("an account you already have: one sign-in tried, then held", status("exists") === "held" && at_("exists").filter((h) => h.what === "signin").length === 1, about("exists"));
  check("a refused Submit isn't clicked again", submits("refused") === 1 && status("refused") === "unconfirmed", about("refused"));
  check("only the posting that says it's closed is expired; a dead link is held", JSON.stringify(expired) === '["closed"]' && status("dead") === "held", JSON.stringify(expired) + about("dead"));
  check("a job it may have sent before is never opened again", !opened.has("careers.sentbefore.example"));
  check("a job not on the list is never opened", !opened.has("careers.notasked.example"));
  check("\"sending\" is saved before every Submit", history.filter((h) => h.status === "sending").every((h) => h.submits === 0) && history.filter((h) => h.status === "sending").length === 4, JSON.stringify(history));
  check("marked applied only when confirmed", ended.filter((o) => o === "submitted").length === 2, JSON.stringify(ended));
  check("no password or code in the trail", !JSON.stringify(trail).includes(PASSWORD) && !JSON.stringify(trail).includes("481920"));
  check("no errors in the side panel", errors.length === 0, errors.join("; "));
} catch (error) {
  failures.push(String(error));
  console.log(`FAIL ${error}`);
} finally {
  if (failures.length) console.log(`Attempts: ${JSON.stringify([...attempts.values()])}\nTrail:\n  ${trail.map((e) => `${e.jobId ?? ""} ${e.kind}: ${e.message}`.slice(0, 220)).join("\n  ")}`);
  await context.close();
  sites.close();
  rmSync(profile, { recursive: true, force: true });
}
console.log(failures.length ? `\n${failures.length} failed` : "\nAll passed");
process.exit(failures.length ? 1 : 0);
