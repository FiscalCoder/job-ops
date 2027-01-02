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

// Google's, cut down and made up: the posting, then two pages of one app; a field inside a web component,
// a list of its own making, and a sign-in on another address.
const GOOGLE = `<!doctype html><title>Careers</title><body><div id="app"><h1>Engineer</h1><button id="apply">Apply</button></div><script>
const app = document.getElementById("app"), sent = (window.sentWith = {});
class CityBox extends HTMLElement { connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = '<label>City <input name="city" required></label>'; } }
customElements.define("city-box", CityBox);
document.getElementById("apply").onclick = () => { history.pushState({}, "", "/about/careers/applications/apply");
  app.innerHTML = '<h1>Your application</h1><form id="f"><label>First name <input name="first" required></label><label>Email <input type="email" name="email" required></label><label>Phone <input type="tel" name="phone" required></label><city-box></city-box><label>Resume <input type="file" name="resume"></label><button>Next</button></form>';
  document.getElementById("f").onsubmit = (e) => { e.preventDefault(); const d = new FormData(e.target); Object.assign(sent, { first: d.get("first"), email: d.get("email"), phone: d.get("phone"), resume: d.get("resume").name, city: document.querySelector("city-box").shadowRoot.querySelector("input").value });
    history.pushState({}, "", "/about/careers/applications/apply/2");
    app.innerHTML = '<h1>Questions</h1><form id="g"><label for="n">Notice period</label><select id="n" name="notice" required><option value="">Select</option><option>30 days</option><option>60 days</option></select><label>Why this role? <textarea name="why" required></textarea></label><label>Expected salary <input name="pay" required></label><button>Submit</button></form>';
    document.getElementById("g").onsubmit = (e) => { e.preventDefault(); const d = new FormData(e.target); Object.assign(sent, { notice: d.get("notice"), why: d.get("why"), pay: d.get("pay") }); app.innerHTML = "<h1>Thank you for applying</h1>"; }; }; };
</script>`;
// A company's own form with a dropdown of its own making: only the steps saved for this site open it.
const COMPANY = `<!doctype html><body><h1>Apply</h1><form id="c"><label>Email <input type="email" name="email" required></label><label>Phone <input name="phone" type="tel"></label>
<div id="shift-box"><span id="sl">Preferred rota</span><input id="shift" aria-labelledby="sl" required autocomplete="off"><b id="opener">v</b><div id="menu"></div></div><button>Submit</button></form><script>
document.getElementById("shift").oninput = (e) => { e.target.value = ""; };
document.getElementById("opener").onclick = () => { document.getElementById("menu").innerHTML = '<div role="option">Early</div><div role="option">Late</div>';
  for (const o of document.querySelectorAll("#menu div")) o.onclick = () => { document.getElementById("shift").value = o.textContent; document.getElementById("menu").innerHTML = ""; }; };
document.getElementById("c").onsubmit = (e) => { e.preventDefault(); sessionStorage.sent = JSON.stringify({ email: document.querySelector("[name=email]").value, shift: document.getElementById("shift").value }); location.href = "/done"; };
</script>`;
const LIST = `<!doctype html><body><a href="https://www.google.com/about/careers/applications/jobs/1" data-phone-job="j9" data-name="Google: Engineer">Google: Engineer</a>`;
const ANSWERS = { "First name": "Testy", Email: "testy@example.com", Phone: "5550100", City: "Chennai", "Notice period": "30 days", "Why this role?": "Because.\nReally.", "Preferred rota": "Late" };

const entry = (ref, type, value, more = {}) => ({ ref, label: ref, section: "x", type, required: true, actionClass: "auto", status: "fill", value, optionValues: null, source: "test", ...more });
const PLANS = {
  lever: [entry("resume", "file", null), entry("name", "text", "Testy McTest"), entry("email", "text", "testy@example.com"), entry("phone", "text", "5550100"), entry("location", "text", "Chennai"),
    entry("cards[a][field0]", "select", ["5-7 years"]), entry("cards[a][field1]", "select", ["Yes"]), entry("cards[a][field2]", "textarea", "Line one\nLine two"), entry("pay", "text", null, { status: "needs-you", label: "Expected pay" })],
  ashby: [entry("_systemfield_name", "text", "Testy McTest"), entry("tel1", "text", "5550100"), entry("_systemfield_resume", "file", null), entry("city", "text", "Chennai"), entry("work", "select", ["Yes"]), entry("lvl", "select", ["Senior"])],
};

const browser = await firefox.launch(process.env.FIREFOX ? { executablePath: process.env.FIREFOX } : {});
async function open(site, { token = "t", leverAnswer = "thanks", started } = {}) {
  const context = await browser.newContext({ viewport: { width: 412, height: 915 } });
  const calls = [];
  const host = site === "company" ? "https://careers.example.net" : site === "list" ? "https://apply.example" : site === "lever" ? "https://jobs.lever.co" : "https://jobs.ashbyhq.com";
  const store = { token, ...(started ? { started } : {}) };
  await context.exposeFunction("gmSet", (k, v) => void (store[k] = v));
  await context.exposeFunction("gmStore", () => store);
  await context.exposeFunction("gmCall", (method, url, auth, data) => {
    const path = new URL(url).pathname;
    calls.push(`${method} ${path}${data ? ` ${data}` : ""}`);
    if (auth !== "Bearer t") return { status: 401, text: "{}" };
    const ok = (d) => ({ status: 200, text: JSON.stringify({ ok: true, data: d }) });
    if (path === "/queue") return ok(["j1", "j2", "j3"].map((jobId) => ({ jobId, employer: "Acme", target: { postingUrl: `${host}/acme/${jobId === "j3" ? ID.replace("1111", "9999") : ID}` } })));
    if (path === "/recipes") return ok(url.includes("careers.example.net") ? [{ labelKey: "preferred rota", worked: 2, failed: 0, steps: [{ action: "click", value: "#opener" }, { action: "pick", value: "{value}" }] }] : []);
    if (path === "/plans/j9/page")
      return ok({ entries: JSON.parse(data).fields.map((f) => {
        const value = ANSWERS[f.label.replace(/\s*\*$/, "")] ?? null;
        return { ...entry(f.ref, f.kind === "file" ? "file" : f.options?.length ? "select" : "text", value), label: f.label, status: value || f.kind === "file" ? "fill" : "needs-you" };
      }) });
    if (path === "/plans/j1") return ok({ entries: PLANS[site] });
    if (path.endsWith("/resume.pdf")) return { status: 200, pdf: true };
    return ok({});
  });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const html = (body) => route.fulfill({ contentType: "text/html", body });
    if (url.hostname === "apply.example") return html(LIST);
    if (url.hostname === "careers.example.net") return html(url.pathname === "/done" ? "<!doctype html><body><h1>Thank you for applying</h1>" : COMPANY);
    if (url.hostname === "www.google.com") return html(GOOGLE);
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
  await page.goto(site === "list" ? `${host}/#phone` : `${host}/acme/${ID}`);
  const says = (text) => page.waitForFunction((t) => document.getElementById("ac-phone")?.textContent.includes(t), text, { timeout: 30_000 }).catch(async () => {
    throw new Error(`Never said "${text}", but: ${await page.evaluate(() => document.getElementById("ac-phone")?.textContent)} ${errors}`);
  });
  return { page, calls, says, context };
}

await Promise.all([
  (async () => {
    const { page, calls } = await open("company");
    await page.waitForTimeout(3_000);
    assert.equal(await page.locator("#ac-phone").count(), 0, "nothing shows on a site without a job started");
    assert.deepEqual(calls, [], "and nothing is asked of the server");
    console.log("ok: idle on every site until you start a job");
  })(),
  (async () => {
    const { page, calls, says } = await open("company", { started: { jobId: "j9", name: "Other Co: Engineer", at: Date.now() } });
    await says("Other Co: Engineer");
    await page.click("#ac-phone button");
    await says("3 of 3 filled");
    assert.ok(!calls.some((c) => c.includes("/act")), "no new steps are asked of Claude");
    assert.ok(!calls.some((c) => c === "POST /recipes" || c.startsWith("POST /recipes ")), "how it went on the phone isn't counted against the site's steps");
    await page.click("#c button");
    await says("Marked as applied");
    assert.deepEqual(await page.evaluate(() => JSON.parse(sessionStorage.sent)), { email: "testy@example.com", shift: "Late" });
    console.log("ok: any company's form, with the steps saved for that site; a thank-you on a page of its own counts");
  })(),
  (async () => {
    const { page, calls, says } = await open("company", { started: { jobId: "j9", name: "Other Co: Engineer", at: Date.now() } });
    await says("Stop for this job");
    await page.click("#ac-phone button:last-child");
    await page.reload();
    await page.waitForTimeout(3_000);
    assert.equal(await page.locator("#ac-phone").count(), 0);
    assert.deepEqual(calls, []);
    console.log("ok: stopped by you, it stays away");
  })(),
  (async () => {
    const { page, calls, says } = await open("list");
    await page.waitForTimeout(1_000);
    await page.click("a");
    await says("Google: Engineer");
    await page.waitForTimeout(2_500);
    assert.ok(!calls.some((c) => c.includes("/plans/")), "nothing is read before you tap");
    await page.click("#apply");
    await page.click("#ac-phone button");
    await says("5 of 5 filled");
    await page.click("#f button");
    await says("open the application form");
    await page.click("#ac-phone button");
    await says("Expected salary");
    await page.fill("[name=pay]", "100");
    await page.waitForTimeout(4_500);
    const told = () => calls.filter((c) => c.startsWith("POST /trace/")).join("\n");
    assert.match(told(), /"kind":"phone-filled","stepSeq":null,"message":"On the phone: 5 of 5 filled"/);
    assert.match(told(), /yours: Expected salary/);
    assert.match(told(), /Expected salary: changed to \\"100\\" \(it had \\"\\"\)/);
    assert.match(told(), /POST \/trace\/snapshots .*"kind":"dom","content"/);
    assert.ok(calls.some((c) => c.startsWith("POST /plans/j9/settled ") && c.includes('"planned":null,"value":"100"')), "what you put is planned that way if you come back");
    assert.ok(!calls.some((c) => c.includes("outcome")), "not marked before Submit");
    await page.click("#g button");
    await says("Marked as applied");
    assert.deepEqual(await page.evaluate(() => window.sentWith), { first: "Testy", email: "testy@example.com", phone: "5550100", resume: "Testy_Resume_Acme.pdf", city: "Chennai", notice: "30 days", why: "Because.\nReally.", pay: "100" });
    assert.ok(calls.includes('POST /kit/j9/outcome {"outcome":"applied"}'));
    console.log("ok: a job tapped in the list is filled a page at a time where you're signed in, only when you tap");
  })(),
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
