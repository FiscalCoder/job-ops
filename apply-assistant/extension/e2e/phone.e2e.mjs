// The phone's script (src/phone/) in Firefox, on FAKE Lever and Ashby forms (Ashby's in React, as the
// real one): filled from a stub server, Submit pressed by the test, marked applied on the thank-you.
// Nothing real is contacted. node e2e/phone.e2e.mjs (FIREFOX=<firefox.exe> for another Playwright Firefox)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { build } from "esbuild";

const { firefox } = createRequire(new URL("../../../package.json", import.meta.url))("playwright");
const ID = "11111111-2222-3333-4444-555555555555";
const SCRIPT = ".output/phone.test.user.js";
execFileSync(process.execPath, ["src/phone/build.mjs", SCRIPT, "https://apply.example"]);
const script = readFileSync(SCRIPT, "utf8");

const LEVER = `<!doctype html><title>Role</title><body><h1>Engineer</h1><form id="application-form" method="post" action="/acme/${ID}/apply">
<input type="file" name="resume"><input name="name"><input name="email" type="email"><input name="phone">
<input name="location" id="location-input"><div id="places"></div><input type="hidden" id="selected-location" name="selectedLocation">
<select name="cards[a][field0]"><option value="">Select...</option><option>Less than 5 years</option><option>5-7 years</option></select>
<label><input type="radio" name="cards[a][field1]" value="Yes">Yes</label><label><input type="radio" name="cards[a][field1]" value="No">No</label>
<textarea name="cards[a][field2]"></textarea><button id="btn-submit">Submit application</button></form>
<script>
document.querySelector("[name=resume]").addEventListener("change", () => setTimeout(() => { document.querySelector("[name=name]").value = "WRONG FROM RESUME"; }, 800));
const box = document.getElementById("location-input"), places = document.getElementById("places");
box.addEventListener("input", () => setTimeout(() => { places.innerHTML = ["Chennai, Tamil Nadu, IND", "Chennai Road, XX"].map((p) => '<div class="dropdown-location">' + p + "</div>").join("");
  for (const d of places.children) d.addEventListener("click", () => { box.value = d.textContent; document.getElementById("selected-location").value = d.textContent; places.innerHTML = ""; }); }, 300));
</script>`;

const ashbyApp = (
  await build({
    stdin: {
      resolveDir: new URL("../../../", import.meta.url).pathname.replace(/^\/(\w:)/, "$1"),
      loader: "jsx",
      contents: `import React, { useState } from "react"; import { createRoot } from "react-dom/client";
function App() {
  const [v, set] = useState({ name: "", phone: "", city: "" }); const [yes, setYes] = useState(null); const [pick, setPick] = useState(""); const [open, setOpen] = useState(false); const [file, setFile] = useState(""); const [sent, setSent] = useState(false);
  if (sent) { window.sentWith = { ...v, yes, pick, file }; return <p>Your application was successfully submitted.</p>; }
  return <div>
    <div data-field-path="_systemfield_name"><input id="_systemfield_name" value={v.name} onChange={(e) => set({ ...v, name: e.target.value })} /></div>
    <div data-field-path="tel1"><input id="tel1" type="tel" value={v.phone} onChange={(e) => set({ ...v, phone: e.target.value })} /></div>
    <div data-field-path="_systemfield_resume"><input type="file" onChange={(e) => setFile(e.target.files[0].name)} /></div>
    <div data-field-path="city"><input role="combobox" value={v.city} onChange={(e) => { set({ ...v, city: e.target.value }); setOpen(true); }} />{open && <div>{["Chennai, India", "Delhi, India"].filter((c) => c.toLowerCase().includes(v.city.toLowerCase())).map((c) => <div role="option" key={c} onClick={() => { set({ ...v, city: c }); setOpen(false); }}>{c}</div>)}</div>}</div>
    <div data-field-path="work"><button aria-pressed={yes === true} onClick={() => setYes(true)}>Yes</button><button aria-pressed={yes === false} onClick={() => setYes(false)}>No</button></div>
    <div data-field-path="lvl">{["Junior", "Senior"].map((o) => <span key={o}><input type="radio" id={"lvl-" + o} name={"x_lvl"} checked={pick === o} onChange={() => setPick(o)} /><label htmlFor={"lvl-" + o}>{o}</label></span>)}</div>
    <button id="submit" onClick={() => setSent(true)}>Submit Application</button></div>;
}
createRoot(document.getElementById("root")).render(<App />);`,
    },
    bundle: true, write: false, format: "iife", jsx: "transform", define: { "process.env.NODE_ENV": '"production"' },
  })
).outputFiles[0].text;

const entry = (ref, type, value, more = {}) => ({ ref, label: ref, section: "x", type, required: true, actionClass: "auto", status: "fill", value, optionValues: null, source: "test", ...more });
const PLANS = {
  lever: [entry("resume", "file", null), entry("name", "text", "Testy McTest"), entry("email", "text", "testy@example.com"), entry("phone", "text", "5550100"), entry("location", "text", "Chennai"),
    entry("cards[a][field0]", "select", ["5-7 years"]), entry("cards[a][field1]", "select", ["Yes"]), entry("cards[a][field2]", "textarea", "Line one\nLine two"), entry("pay", "text", null, { status: "needs-you", label: "Expected pay" })],
  ashby: [entry("_systemfield_name", "text", "Testy McTest"), entry("tel1", "text", "5550100"), entry("_systemfield_resume", "file", null), entry("city", "text", "Chennai"), entry("work", "select", ["Yes"]), entry("lvl", "select", ["Senior"])],
};

const browser = await firefox.launch(process.env.FIREFOX ? { executablePath: process.env.FIREFOX } : {});
async function open(site, { token = "t", leverAnswer = "thanks" } = {}) {
  const context = await browser.newContext({ viewport: { width: 412, height: 915 } });
  const calls = [];
  const host = site === "lever" ? "https://jobs.lever.co" : "https://jobs.ashbyhq.com";
  const store = { token };
  await context.exposeFunction("gmSet", (k, v) => void (store[k] = v));
  await context.exposeFunction("gmStore", () => store);
  await context.exposeFunction("gmCall", (method, url, auth, data) => {
    const path = new URL(url).pathname;
    calls.push(`${method} ${path}${data ? ` ${data}` : ""}`);
    if (auth !== "Bearer t") return { status: 401, text: "{}" };
    const ok = (d) => ({ status: 200, text: JSON.stringify({ ok: true, data: d }) });
    if (path === "/queue") return ok(["j1", "j2", "j3"].map((jobId) => ({ jobId, employer: "Acme", target: { postingUrl: `${host}/acme/${jobId === "j3" ? ID.replace("1111", "9999") : ID}` } })));
    if (path === "/plans/j1") return ok({ entries: PLANS[site] });
    if (path.endsWith("/resume.pdf")) return { status: 200, pdf: true };
    return ok({});
  });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const html = (body) => route.fulfill({ contentType: "text/html", body });
    if (url.pathname.endsWith("/thanks")) return html("<body><h1>Application submitted!</h1>");
    if (site === "lever" && route.request().method() === "POST")
      return leverAnswer === "thanks" ? html(`<script>location.href = "/acme/${ID}/thanks"</script>`) : html(LEVER.replace("<h1>", "<p>There was an error verifying your application. Please try again.</p><h1>"));
    return html(site === "lever" ? LEVER : `<!doctype html><body><div id="root"></div><script>${ashbyApp}</script>`);
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // Violentmonkey's part, on every page load.
  page.on("load", async () => {
    await page.evaluate(
      async ([code]) => {
        const store = await window.gmStore();
        window.GM_getValue = (k, d) => store[k] ?? d;
        window.GM_setValue = (k, v) => { store[k] = v; void window.gmSet(k, v); };
        window.GM_xmlhttpRequest = (d) => void window.gmCall(d.method, d.url, d.headers.authorization, d.data).then((r) =>
          d.onload({ status: r.status, responseText: r.text, response: r.pdf ? new TextEncoder().encode("%PDF-1.4 test").buffer : r.text, responseHeaders: 'content-disposition: attachment; filename="Testy_Resume_Acme.pdf"' }));
        new Function(code)();
      },
      [script],
    ).catch(() => {});
  });
  await page.goto(`${host}/acme/${ID}`);
  const says = (text) => page.waitForFunction((t) => document.getElementById("ac-phone")?.textContent.includes(t), text, { timeout: 30_000 }).catch(async () => {
    throw new Error(`Never said "${text}", but: ${await page.evaluate(() => document.getElementById("ac-phone")?.textContent)} ${errors}`);
  });
  return { page, calls, says, context };
}

await Promise.all([
  (async () => {
    const { page, calls, says } = await open("lever");
    await says("8 of 8 filled");
    await says("Expected pay");
    assert.match(page.url(), /\/apply$/);
    const got = await page.evaluate(() => Object.fromEntries([...new FormData(document.querySelector("form"))].map(([k, v]) => [k, v instanceof File ? v.name : v.replace(/\r/g, "")])));
    assert.deepEqual(got, { resume: "Testy_Resume_Acme.pdf", name: "Testy McTest", email: "testy@example.com", phone: "5550100", location: "Chennai, Tamil Nadu, IND", selectedLocation: "Chennai, Tamil Nadu, IND", "cards[a][field0]": "5-7 years", "cards[a][field1]": "Yes", "cards[a][field2]": "Line one\nLine two" });
    assert.ok(!calls.some((c) => c.includes("outcome")), "not marked before Submit");
    await page.click("#btn-submit");
    await says("Marked as applied");
    assert.deepEqual(calls.filter((c) => c.includes("outcome")), ['POST /kit/j1/outcome {"outcome":"applied"}', 'POST /kit/j2/outcome {"outcome":"applied"}'], "every copy of this posting, no other job");
    console.log("ok: Lever filled, resume's own guess put right, marked applied after the thank-you page");
  })(),
  (async () => {
    const { page, calls, says } = await open("lever", { leverAnswer: "refused" });
    await says("8 of 8 filled");
    await page.click("#btn-submit");
    await says("refused this application");
    await page.waitForTimeout(4_000);
    assert.equal(await page.inputValue("[name=name]"), "", "not filled again by itself");
    assert.ok(!calls.some((c) => c.includes("outcome")));
    console.log("ok: a refusal is said, nothing marked, no loop");
  })(),
  (async () => {
    const { page, calls, says } = await open("ashby");
    await says("6 of 6 filled");
    await page.click("#submit");
    await says("Marked as applied");
    assert.deepEqual(await page.evaluate(() => window.sentWith), { name: "Testy McTest", phone: "5550100", city: "Chennai, India", yes: true, pick: "Senior", file: "Testy_Resume_Acme.pdf" });
    assert.ok(calls.includes('POST /kit/j1/outcome {"outcome":"applied"}'));
    console.log("ok: Ashby's React form keeps every answer, marked applied");
  })(),
  (async () => {
    const { says } = await open("lever", { token: "" });
    await says("sign in");
    console.log("ok: without a login it says where to sign in");
  })(),
]).finally(() => browser.close());
