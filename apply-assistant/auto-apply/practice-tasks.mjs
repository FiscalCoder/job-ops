// tasks.ts on a FAKE Workday Candidate Home: sign in (its first click is swallowed), then the tasks:
// one asks something with no answer and is left, one is a test and never opened, one has every
// kind of question (a Workday list, a select, radios, checkboxes, a text box) and is sent with the
// stub's answers, one is a policy to acknowledge, one's box says something else. The list stays as
// it was after Submit until it's loaded again, as Workday's does. Nothing real is contacted. The deploy runs it in the new image (CHROMIUM is set there):
//   xvfb-run -a node apply-assistant/auto-apply/practice-tasks.mjs
import http from "node:http";
import { doTasks } from "./tasks.ts";

const puppeteer = (await import(process.env.PUPPETEER ?? "puppeteer-core")).default;
const page = (body, script = "") => `<!doctype html><title>Candidate Home</title><body>${body}<script>${script}</script></body>`;
const SIGN_IN = page(
  `<h1>Sign In</h1><label>Email Address<input data-automation-id="email"></label><label>Password<input type="password" data-automation-id="password"></label>
   <div style="position:relative;display:inline-block"><button data-automation-id="signInSubmitButton">Sign In</button><div data-automation-id="click_filter" aria-label="Sign In" style="position:absolute;inset:0"></div></div>`,
  `document.querySelector("[data-automation-id=click_filter]").onclick = () => { if (!window.swallowed) return void (window.swallowed = true); if (document.querySelector("[type=password]").value === "pw") { document.cookie = "in=1"; location.reload(); } };`,
);
const TASKS = {
  a: `<fieldset><legend>Are you willing to relocate? *</legend><input type="radio" id="r1" name="r" value="Yes"><label for="r1">Yes</label><input type="radio" id="r2" name="r" value="No"><label for="r2">No</label></fieldset>
      <fieldset><legend>Notice period *</legend><button type="button" aria-haspopup="listbox" id="np">Select One</button></fieldset>
      <fieldset><legend>Highest degree</legend><select id="deg"><option>Select One</option><option>Bachelor's Degree</option><option>Master's Degree</option></select></fieldset>
      <fieldset><legend>Languages you speak</legend><label><input type="checkbox" value="English"> English</label><label><input type="checkbox" value="Hindi"> Hindi</label><label><input type="checkbox" value="German"> German</label></fieldset>
      <fieldset><legend>Anything else?</legend><textarea id="more"></textarea></fieldset>`,
  b: `<fieldset><legend>Your security clearance number *</legend><input type="text" id="sec"></fieldset>`,
  exam: `<p>A timed test</p>`,
  policy: `<p>I acknowledge that I have read and understand Acme's Anti-Nepotism Policy</p><div data-automation-id="formField-agree"><label for="ag">I Agree*</label><input type="checkbox" id="ag" aria-required="true" value="agreed"></div>
      <div data-automation-id="formField-commentText"><label for="ct">Comment</label><textarea id="ct"></textarea></div>`,
  other: `<p>I acknowledge that I have read this</p><label for="no">I have no relatives at Acme*</label><input type="checkbox" id="no" aria-required="true" value="claimed">`,
};
const TITLES = { a: "Complete Questionnaire a", b: "Complete Questionnaire b", exam: "Take Candidate Assessment", policy: "Acknowledge Anti-Nepotism Policy", other: "Acknowledge Relatives Policy" };
const sent = [];
const opened = [];
const left = new Set(["b", "exam", "a", "policy", "other"]);
const home = () =>
  page(
    `<h1>Candidate Home</h1><h2>My Tasks</h2><p>To Do (${left.size})</p><div id="list">${[...left].map((t) => `<div data-automation-id="taskListRow">${TITLES[t]} <div role="button" tabindex="0" data-task="${t}">${t === "a" || t === "b" || t === "exam" ? "Start" : "Review"}</div></div>`).join("")}</div><p>Applications</p><button>Review</button><div id="task"></div>`,
    `document.querySelectorAll("[data-task]").forEach((b) => (b.onclick = () => {
       const t = b.dataset.task;
       fetch("/open?" + t);
       document.getElementById("task").innerHTML = '<div role="dialog"><form id="q">' + ${JSON.stringify(TASKS)}[t] + '</form><button id="cancel">Cancel</button> <button id="submit">Submit</button></div>';
       const np = document.getElementById("np");
       if (np) np.onclick = () => {
         const box = document.createElement("div");
         box.setAttribute("role", "listbox");
         box.innerHTML = ["Select One", "Immediately", "30 days", "60 days"].map((o) => '<div role="option">' + o + "</div>").join("");
         box.querySelectorAll("[role=option]").forEach((o) => (o.onclick = () => { np.textContent = o.textContent; box.remove(); }));
         document.body.append(box);
       };
       document.addEventListener("keydown", (e) => { if (e.key === "Escape") document.querySelectorAll("[role=listbox]").forEach((l) => l.remove()); });
       document.getElementById("cancel").onclick = () => (document.getElementById("task").innerHTML = "");
       document.getElementById("submit").onclick = () => {
         const f = document.getElementById("q");
         const got = { task: t, radio: f.querySelector("[type=radio]:checked")?.value ?? "", list: np?.textContent ?? "", degree: f.querySelector("select")?.value ?? "",
           langs: [...f.querySelectorAll("[type=checkbox]:checked")].map((c) => c.value).join(","), more: f.querySelector("textarea")?.value ?? "", sec: f.querySelector("#sec")?.value ?? "" };
         fetch("/submit", { method: "POST", body: JSON.stringify(got) }).then(() => (document.getElementById("task").innerHTML = ""));
       };
     }));`,
  );
const server = http.createServer((req, res) => {
  if (req.url === "/submit") {
    let body = "";
    req.on("data", (c) => (body += c));
    return req.on("end", () => {
      const got = JSON.parse(body);
      sent.push(got);
      left.delete(got.task);
      res.end("{}");
    });
  }
  if (req.url.startsWith("/open?")) opened.push(req.url.slice(6));
  res.writeHead(200, { "content-type": "text/html" });
  res.end(/in=1/.test(req.headers.cookie ?? "") ? home() : SIGN_IN);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const ANSWERS = { "Are you willing to relocate?": "No", "Notice period": "Immediately", "Highest degree": "Master's", "Languages you speak": "English, Hindi", "Anything else?": "No, thank you." };
const browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM, headless: false, args: ["--no-sandbox"] });
let failed = 0;
const check = (what, ok, detail = "") => (ok ? console.log(`ok   ${what}`) : (failed++, console.log(`FAIL ${what} ${detail}`)));
try {
  const asked = [];
  const result = await doTasks(await browser.newPage(), `http://127.0.0.1:${server.address().port}/c/userHome`, { email: "testy@example.com", password: "pw" }, async (fields) => {
    asked.push(...fields);
    return fields.map((f) => ({ ref: f.ref, status: ANSWERS[f.label] ? "fill" : "needs-you", value: ANSWERS[f.label] ?? null }));
  });
  const a = sent.find((s) => s.task === "a");
  check("every kind of question is read, the Workday list's choices too", asked.find((f) => f.label === "Notice period")?.options.join() === "Immediately,30 days,60 days" && asked.filter((f) => f.required).length === 3, JSON.stringify(asked));
  check("the task is sent with each answer in its place", a?.radio === "No" && a.list === "Immediately" && a.degree === "Master's Degree" && a.langs === "English,Hindi" && a.more === "No, thank you.", JSON.stringify(a));
  check("a required question without an answer: that task is left, not sent", !sent.some((s) => s.task === "b") && /^Yours to do: .*security clearance/.test(result.left[0]), JSON.stringify(result));
  check("a test is yours: never opened, and said", !opened.includes("exam") && /^Yours to do: Take Candidate Assessment/.test(result.left[1]), JSON.stringify({ opened, result }));
  const policy = sent.find((s) => s.task === "policy");
  check("a policy is acknowledged, its comment left empty", policy?.langs === "agreed" && policy.more === "", JSON.stringify(policy));
  check("a box that says something about you isn't ticked", !sent.some((s) => s.task === "other") && /^Yours to do: Acknowledge Relatives/.test(result.left[2]), JSON.stringify(result));
  check("two done, though the list showed them until it was loaded again", result.done === 2 && result.left.length === 3, JSON.stringify(result));
} catch (error) {
  failed++;
  console.log(`FAIL ${error}`);
} finally {
  await browser.close();
  server.close();
}
console.log(failed ? `\n${failed} failed` : "\nAll passed");
process.exit(failed ? 1 : 0);
