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
const RENEWED = "Qn4#tWz8!hJm2$Rp";
// arbeitnow's own form only starts the application at JOIN, which emails a link to its last steps.
const ARBEITNOW = "https://www.arbeitnow.com:8443";
const JOIN = "https://join.com:8443";
const JOIN_LINK = `${JOIN}/auth/candidates/complete-application/tok?applicationId=1`;
// Self-heal's look run: an application already sent, its emailed link to finish it.
const LOOK_TOKEN = "tok0123456789abcdefghijkl";
const at = (id, p = "/job") => `https://careers.${id}.example:8443${p}`;

const IDS = ["code", "signup", "silent", "captcha", "salary", "unsure", "exists", "refused", "closed", "dead", "workday", "slow", "school", "late", "hung", "sentbefore", "twice", "upload", "notasked", "reset", "gate", "earlier", "latecode", "join", "sf", "icims"].filter((id) => !process.env.ONLY || process.env.ONLY.split(",").includes(id));
const JOBS = IDS.map((jobId, i) => ({
  jobId,
  score: 99 - i,
  jobUrl: jobId === "dead" ? "https://careers.dead.invalid/job" : jobId === "join" ? `${ARBEITNOW}/jobs/acme` : jobId === "workday" ? "https://acme.workday.myworkdayjobs.com:8443/en-US/careers/job/Engineer_R1" : jobId === "late" ? "https://late.late.myworkdayjobs.com:8443/en-US/careers/job/Engineer_R2/apply/applyManually" : at(jobId),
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
// Linked boxes, as Oracle's: typing goes on to the next, Backspace in an empty one empties the one before.
const LINKED = `document.querySelectorAll("input").forEach((box, i, all) => {
  box.addEventListener("input", () => box.value && all[i + 1]?.focus());
  box.addEventListener("keydown", (e) => { if (e.key === "Backspace" && !box.value && all[i - 1]) { all[i - 1].value = ""; all[i - 1].focus(); } });
});`;
const CODE = `document.body.innerHTML = '<h1>Security code</h1><p>We sent a security code to your email.</p>' +
  '<div id="say" role="alert"></div>' + [1,2,3,4,5,6].map((n) => '<input maxlength="1" aria-label="Security code digit ' + n + '">').join("") +
  '<button id="go">Submit application</button>';
  document.querySelectorAll("input").forEach((i) => i.addEventListener("input", () => i.nextElementSibling?.focus()));
  document.getElementById("go").onclick = () => {
    const code = [...document.querySelectorAll("input")].map((i) => i.value).join("");
    fetch("/hit?what=code-" + code);
    if (code === "481920") { ${THANKS} } else document.getElementById("say").textContent = "Wrong code";
  };`;

// SuccessFactors' sign-up: a retyped email, your name, phone and country, a privacy statement to
// accept in a window of its own, and a hint over the next box that takes its first click.
const SF_LABELS = { user: "Email Address", again: "Retype Email Address", pwd: "Choose Password", pwd2: "Retype Password", first: "First Name", last: "Last Name", tel: "Phone Number" };
const SF_SIGNUP = page(
  `<h1>Career Opportunities: Create an Account</h1><div id="say" role="alert"></div><p>Already a registered user? <a href="/signin">Please sign in</a></p>
   ${Object.entries(SF_LABELS).map(([id, label]) => `<p style="position:relative"><label for="${id}">${label}:</label><input id="${id}" aria-required="true" type="${id.startsWith("pwd") ? "password" : "text"}"></p>`).join("")}
   <p><label for="itu">Country/Region Code:</label><select id="itu"><option value="">- Select -</option><option value="AL">Albania (+355)</option><option value="IN">India (+91)</option></select></p>
   <p><label for="home">Country/Region of Residence:</label><select id="home"><option value="">- Select -</option><option value="AL">Albania</option><option value="IN">India</option></select></p>
   <p><label><input type="checkbox" id="news">Receive new job posting notifications</label></p>
   <a id="dp" role="button" tabindex="0" aria-haspopup="dialog" aria-label="Terms of Use Read and accept the data privacy statement. Required">Read and accept the data privacy statement.</a>
   <input type="hidden" id="dpcs" name="fbclc_dpcsId"><p><button id="go">Create Account</button></p>`,
  `const el = (id) => document.getElementById(id);
   const hint = document.createElement("div"); hint.style = "position:absolute;inset:0;background:#eee";
   el("pwd2").parentElement.append(hint); hint.onclick = () => hint.remove();
   el("dp").onclick = () => setTimeout(() => {
     const box = document.createElement("div"); box.setAttribute("role", "dialog");
     box.innerHTML = "<p>Statement for " + el("home").value + "</p><button>Cancel</button><button id='yes'>Accept</button>";
     document.body.prepend(box);
     document.getElementById("yes").onclick = () => { el("dpcs").value = "7-" + el("home").value; box.remove(); };
   }, 700);
   el("go").onclick = async () => {
     const d = Object.fromEntries([...document.querySelectorAll("input, select")].map((i) => [i.id, i.type === "checkbox" ? i.checked : i.value]));
     await fetch("/hit?what=signup&data=" + encodeURIComponent(JSON.stringify(d)));
     if (Object.entries(d).some(([id, v]) => id !== "news" && !v) || d.user !== d.again || d.pwd !== d.pwd2) el("say").textContent = "Please complete all required fields and re-submit.";
     else location.href = "/form";
   };`,
);
// iCIMS: the email's Next does nothing while an invisible captcha waits for an answer.
const ICIMS = page(
  `<h1>Enter Your Information</h1><form id="f"><label>Email <input type="email" name="email"></label><textarea name="h-captcha-response" style="display:none"></textarea><button type="submit">Next</button></form>`,
  `document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); ${hit("next")}; });`,
);

const SITES = {
  [at("sf")]: jobPage("/signup"),
  [at("sf", "/signup")]: SF_SIGNUP,
  [at("sf", "/form")]: form("", THANKS),
  [at("icims")]: jobPage("/login"),
  [at("icims", "/login")]: ICIMS,
  [at("code")]: jobPage("/form"),
  [at("code", "/form")]: form("", CODE + LINKED),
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
  // A job alert's email box next to Apply; then a Next that shows up late and takes its time, while
  // Claude's own read of the page comes back.
  [at("twice")]: page(`<main><h1>Engineer</h1><label>Email address <input type="email" id="alerts"></label><button id="al">Continue</button><a href="/form?utm_source=indeed" onclick="return false">Apply now</a></main>`, `document.getElementById("al").onclick = () => ${hit("alerts")};`),
  [at("twice", "/form?utm_source=indeed")]: page(
    `<h1>About you</h1><form id="f">${FIELDS}<button type="submit" id="go" style="display:none">Continue</button></form>`,
    `setTimeout(() => { document.getElementById("go").style.display = ""; }, 5000);
     document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); ${hit("next")}; setTimeout(() => { location.href = "/form2"; }, 8000); });`,
  ),
  [at("twice", "/form2")]: form("", THANKS),
  // Its Continue shows only once you used its own upload button (Avature): a file put straight in isn't enough.
  [at("upload")]: page(
    `<h1>Apply</h1><a id="up" role="button" tabindex="0">Upload your Resume</a>
     <form id="f"><div id="part" style="display:none"><label for="cv">Upload your Resume *</label><input id="cv" type="file" name="cv"><button type="submit">Continue</button></div></form>`,
    `const cv = document.getElementById("cv"); let used = false;
     cv.addEventListener("click", (e) => { if (!e.defaultPrevented) ${hit("window")}; });
     document.getElementById("up").onclick = () => { used = true; cv.click(); };
     cv.addEventListener("change", () => { alert("Your resume is being read"); if (confirm("Delete your application?")) ${hit("deleted")}; if (used) document.getElementById("part").style.display = ""; });
     document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); fetch("/hit?what=" + (cv.files.length ? "next" : "empty")); location.href = "/form2"; });`,
  ),
  [at("upload", "/form2")]: form("", THANKS),
  [at("silent")]: form("", ""),
  [at("captcha")]: form(
    `<iframe src="https://www.recaptcha.example:8443/recaptcha/anchor" width="304" height="78"></iframe>`,
    THANKS,
  ),
  [at("salary")]: form(`<p><label for="pay">Expected salary</label><input id="pay" name="pay" required></p>`, THANKS),
  [at("unsure")]: form(`<p><label for="team">Team size led</label><input id="team" name="team"></p>`, THANKS),
  // An account of yours from before: the saved password is refused until a new one is set by its emailed link.
  [at("reset")]: jobPage("/signin"),
  [at("reset", "/signin")]: page(
    `<h1>Sign in to apply</h1><div id="say" role="alert"></div><form id="f">
     <label>Email Address <input type="email" name="email"></label>
     <label>Password <input type="password" name="p1"></label>
     <button type="submit">Sign In</button></form><a href="/forgot">Forgot your password?</a>`,
    `document.getElementById("f").addEventListener("submit", async (e) => {
       e.preventDefault();
       const d = Object.fromEntries(new FormData(e.target));
       await fetch("/hit?what=signin&data=" + encodeURIComponent(JSON.stringify(d)));
       if (d.p1 && d.p1 === localStorage.pw) location.href = "/form";
       else document.getElementById("say").textContent = "Wrong email or password";
     });`,
  ),
  [at("reset", "/forgot")]: page(
    `<h1>Forgot password</h1><form id="f"><label>Email <input type="email" name="email"></label><button type="submit">Reset Password</button></form>`,
    `document.getElementById("f").addEventListener("submit", (e) => {
       e.preventDefault();
       fetch("/hit?what=forgot&data=" + encodeURIComponent(JSON.stringify(Object.fromEntries(new FormData(e.target)))));
       document.body.innerHTML = "<p>We sent you a password reset link.</p>";
     });`,
  ),
  [at("reset", "/newpass?t=1")]: page(
    `<form id="f"><label>New password <input type="password" name="p1"></label><label>Confirm new password <input type="password" name="p2"></label><button type="submit">Set new password</button></form>`,
    `document.getElementById("f").addEventListener("submit", (e) => {
       e.preventDefault();
       const d = Object.fromEntries(new FormData(e.target));
       if (d.p1 === d.p2) localStorage.pw = d.p1;
       fetch("/hit?what=newpass&data=" + encodeURIComponent(JSON.stringify(d)));
       document.body.innerHTML = "<p>Your password has been changed.</p>";
     });`,
  ),
  [at("reset", "/form")]: form("", THANKS),
  // No Apply button: only "Sign in" in the header, which Claude names, and the sign-in behind it.
  [at("gate")]: page(`<header><a href="/signin">Sign in</a></header><h1>Engineer</h1><p>Sign in or create an account to apply for this job.</p>`),
  [at("gate", "/signin")]: SIGNIN,
  [at("gate", "/form")]: form("", THANKS),
  // Its confirmation email came on an earlier try, and no new one comes: that unopened link, once.
  // Oracle: after Next the page changes at once, and its code's boxes come a moment later.
  [at("latecode")]: jobPage("/form"),
  [at("latecode", "/form")]: page(
    `<h1>Apply</h1><form id="f">${FIELDS}<button type="submit">Next</button></form>`,
    `document.getElementById("f").addEventListener("submit", (e) => {
       e.preventDefault();
       ${hit("next")};
       document.body.innerHTML = '<h1>Apply</h1><h2>Verify your email</h2><p>testy@example.com</p><div id="box"></div><button id="go">Verify</button>';
       setTimeout(() => {
         document.getElementById("box").innerHTML = '<p>We sent a code to your email.</p>' + [1,2,3,4,5,6].map((n) => '<input maxlength="1" aria-label="Enter verification code digit ' + n + ' of six.">').join("");
       }, 2000);
       document.getElementById("go").onclick = () => {
         const code = [...document.querySelectorAll("#box input")].map((i) => i.value).join("");
         fetch("/hit?what=code-" + code);
         if (code === "481920") location.href = "/form2";
       };
     });`,
  ),
  [at("latecode", "/form2")]: form("", THANKS),
  [`${ARBEITNOW}/jobs/acme`]: page(
    `<h1>Engineer</h1><form id="f">${FIELDS}<button type="submit">Submit application</button></form>`,
    `document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); ${hit("quick")}; document.body.innerHTML = "<h1>Engineer</h1><p>Applied today</p><p>Your job application has been sent successfully.</p>"; });`,
  ),
  [JOIN_LINK]: page(`<h1>Confirm your CV</h1><p>Resume.pdf</p><button id="go">Continue</button>`, `document.getElementById("go").onclick = () => { ${hit("cv")}; location.href = "/apply/2/phone"; };`),
  [`${JOIN}/apply/2/phone`]: page(
    `<h1>How can we reach you?</h1><form id="f"><p><label for="phone">Phone</label><input id="phone" name="phone"></p><button type="submit">Continue</button></form>`,
    `document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); fetch("/hit?what=next&data=" + encodeURIComponent(JSON.stringify(Object.fromEntries(new FormData(e.target))))).then(() => { location.href = "/apply/2/send"; }); });`,
  ),
  [`${JOIN}/apply/2/send`]: page(`<h1>Review</h1><p>All set.</p><button id="go">Submit application</button>`, `document.getElementById("go").onclick = () => { ${hit("submit")}; ${THANKS} };`),
  [at("looked", `/finish/${LOOK_TOKEN}?t=${LOOK_TOKEN}`)]: page(
    `<h1>Finish your application</h1><form id="f"><p><label for="phone">Phone</label><input id="phone" name="phone"></p><button type="submit">Continue</button></form>`,
    `document.getElementById("f").addEventListener("submit", (e) => { e.preventDefault(); fetch("/hit?what=next&data=" + encodeURIComponent(JSON.stringify(Object.fromEntries(new FormData(e.target))))).then(() => { location.href = "/finish2"; }); });`,
  ),
  [at("looked", "/finish2")]: page(`<h1>Review</h1><p>All set.</p><button id="go">Submit application</button>`, `document.getElementById("go").onclick = () => { ${hit("submit")}; ${THANKS} };`),
  [at("earlier")]: jobPage("/signin"),
  [at("earlier", "/signin")]: SIGNIN,
  [at("earlier", "/signup")]: SIGNUP,
  [at("earlier", "/verify?t=1")]: page("<h1>Verified</h1>", hit("verified")),
  [at("earlier", "/form")]: form("", THANKS),
  [at("exists")]: jobPage("/signup"),
  [at("exists", "/signup")]: SIGNUP,
  [at("exists", "/signin")]: SIGNIN,
  [at("refused")]: form(`<div id="say" role="alert"></div>`, `document.getElementById("say").textContent = "Phone is not valid";`),
  [at("closed")]: page("<h1>Sorry, this job is no longer available</h1>"),
  [at("sentbefore")]: form("", THANKS),
  [at("hung")]: form(`<div id="say" role="alert"></div>`, `document.getElementById("say").textContent = "Phone is not valid";`),
  [at("notasked")]: form("", THANKS),
  "https://www.recaptcha.example:8443/recaptcha/anchor": page("I'm not a robot"),
};

// Workday: ways to apply in a pop-up, "Sign in with email" first, an account refused until its
// emailed link is opened, an emailed code at sign-in, a blank page between steps, then the wizard.
const WD = "https://acme.workday.myworkdayjobs.com:8443";
const STEP = (name) => `<ol><li data-automation-id="progressBarActiveStep">${name}</li></ol>`;
SITES[`${WD}/en-US/careers/job/Engineer_R1`] = page(
  `<header><button>Sign In</button></header><h1>Engineer</h1><a role="button" href="#" id="a">Apply</a><div id="pop"></div>`,
  `document.getElementById("a").onclick = (e) => { e.preventDefault(); document.getElementById("pop").innerHTML =
    '<div role="dialog"><h2>Start Your Application</h2><a role="button" href="/en-US/careers/job/Engineer_R1/apply/applyManually">Apply Manually</a></div>'; };`,
);
SITES[`${WD}/activate?t=1`] = page("<h1>Verified</h1>", `localStorage.ok = "1"; ${hit("verified")}`);
SITES[`${WD}/en-US/careers/job/Engineer_R1/apply/applyManually`] = page(
  `<header><button>Sign In</button></header><div data-automation-id="applyFlowPage" id="app"></div>`,
  String.raw`const app = document.getElementById("app");
   const tell = (what, d) => fetch("/hit?what=" + what + "&data=" + encodeURIComponent(JSON.stringify(d ?? null)));
   const on = (id, fn) => { document.getElementById(id).onclick = fn; };
   const val = (id) => document.getElementById(id).value;
   const draw = (step, html, then) => {
     app.innerHTML = step ? '<ol><li data-automation-id="progressBarActiveStep">' + step + '</li></ol>' : "";
     setTimeout(() => { app.innerHTML += html; then?.(); }, 2500);
   };
   const SIGN = "Create Account/Sign In";
   const box = (id, label, type = "text") => '<div data-automation-id="formField-' + id + '" data-fkit-id="f--' + id + '"><label for="f--' + id + '">' + label + '<abbr>*</abbr></label><input id="f--' + id + '" type="' + type + '" aria-required="true"></div>';
   // As on the real page, a filter sits over the button and takes the click.
   const covered = (id, label) => '<div style="position:relative;width:200px"><button type="button">' + label + '</button><div id="' + id + '" role="button" aria-label="' + label + '" style="position:absolute;inset:0"></div></div>';
   const signIn = (say = "") => draw(SIGN, '<h2>Sign In</h2><div role="alert">' + say + '</div>' + box("email", "Email Address") + box("password", "Password", "password") + covered("go", "Sign In") + '<button id="up">Create Account</button>', () => {
     on("up", signUp);
     on("go", () => { tell("signin"); if (!localStorage.ok) return signIn("Wrong email or password, or the account isn't verified"); code(); });
   });
   const signUp = () => draw(SIGN, '<h2>Create Account</h2>' + box("email", "Email Address") + box("password", "Password", "password") + box("verifyPassword", "Verify New Password", "password") + covered("go", "Create Account") + '<button id="in">Sign In</button>', () => {
     on("in", () => signIn());
     on("go", () => { tell("signup", { email: val("f--email"), p1: val("f--password"), p2: val("f--verifyPassword") }); app.innerHTML = ""; setTimeout(signIn, 2000); });
   });
   const code = () => draw(SIGN, '<h2>Check your email</h2><label>Verification code <input id="c"></label><button id="go">Verify</button>', () =>
     on("go", () => { tell("code-" + val("c")); if (val("c") === "481920") info(); }));
   const info = () => draw("My Information", box("name", "Full name") + box("mail", "Email") + '<footer><button id="next">Save and Continue</button></footer>', () =>
     on("next", () => { tell("next", { name: val("f--name") }); review(); }));
   const review = () => draw("Review", '<h2>Review</h2><p>Full name: Testy</p><footer><button id="next">Submit</button></footer>', () =>
     on("next", () => { tell("submit"); app.innerHTML = "<h2>Application Submitted</h2>"; }));
   draw(SIGN, '<h2>Sign In</h2><button>Sign in with Google</button><button id="mail">Sign in with email</button>', () => on("mail", () => signIn()));`,
);
// Workday's Application Questions as seen live (2026-12-14): answering one question adds another
// the page didn't have; Next without it is refused, and what was wrong shows until Next works.
SITES["https://late.late.myworkdayjobs.com:8443/en-US/careers/job/Engineer_R2/apply/applyManually"] = page(
  `<style>[role=listbox]{position:absolute;background:#fff;border:1px solid}</style><div data-automation-id="applyFlowPage" id="app"></div>`,
  String.raw`const app = document.getElementById("app");
   const tell = (what, d) => fetch("/hit?what=" + what + "&data=" + encodeURIComponent(JSON.stringify(d ?? null)));
   const $ = (id) => document.getElementById(id);
   const draw = (step, html) => { app.innerHTML = '<ol><li data-automation-id="progressBarActiveStep">' + step + '</li></ol><div id="errors"></div>' + html + '<footer><button id="next">' + (step === "Review" ? "Submit" : "Save and Continue") + '</button></footer>'; };
   const ask = (id, label) => '<div data-automation-id="formField-' + id + '" data-fkit-id="q--' + id + '"><fieldset><legend><p>' + label + '<abbr title="required">*</abbr></p></legend><button type="button" aria-haspopup="listbox" id="q--' + id + '" aria-label=" Select One Required">Select One</button></fieldset></div>';
   const choose = (id, then) => { $("q--" + id).onclick = () => {
     document.querySelector("[role=listbox]")?.remove();
     const list = document.createElement("ul"); list.setAttribute("role", "listbox");
     for (const label of ["Select One", "Yes", "No"]) { const li = document.createElement("li"); li.setAttribute("role", "option"); li.textContent = label;
       li.onclick = () => { $("q--" + id).textContent = label; list.remove(); then?.(label); }; list.append(li); }
     $("q--" + id).after(list);
   }; };
   document.addEventListener("keydown", (e) => { if (e.key === "Escape") document.querySelector("[role=listbox]")?.remove(); });
   draw("Application Questions", ask("eligible", "Are you eligible to work in the country where the job is located?") + '<div id="more"></div>' +
     '<div data-automation-id="formField-ext" data-fkit-id="q--ext"><label for="q--ext">Phone code<abbr>*</abbr></label><input id="q--ext" aria-required="true"></div>');
   choose("eligible", (label) => { if (label !== "Yes" || $("q--sponsor")) return;
     $("more").innerHTML = ask("sponsor", "Will you now or in the future require sponsorship?"); choose("sponsor"); });
   $("next").onclick = () => {
     const wrong = [];
     if ($("q--sponsor")?.textContent === "Select One") wrong.push("The field Will you now or in the future require sponsorship? is required and must have a value.");
     if (!/^\d{4}$/.test($("q--ext").value)) wrong.push("Phone code must be 4 digits.");
     tell("next", { wrong, sponsor: $("q--sponsor")?.textContent });
     $("errors").innerHTML = wrong.map((w) => '<div data-automation-id="errorMessage" role="alert">Error: ' + w + '</div>').join("");
     if (wrong.length) return;
     draw("Review", "<h2>Review</h2>");
     $("next").onclick = () => { tell("submit"); app.innerHTML = "<h2>Application Submitted</h2>"; };
   };`,
);
// Its form is there, but one picture never loads: Chrome calls the tab loading for good.
SITES[at("slow")] = jobPage("/form");
SITES[at("slow", "/form")] = form(`<img src="/hang">`, THANKS);

// Greenhouse's School list: it doesn't have yours, and Enter with nothing to pick sends the form.
SITES[at("school")] = page(
  `<h1>Apply</h1><form id="f">${FIELDS}
   <p><label for="club">Club</label><input id="club" role="combobox" aria-autocomplete="list"></p>
   <p><label for="sch">School</label><input id="sch" role="combobox" aria-autocomplete="list"><span id="one"></span></p>
   <div id="menu" class="select__menu"></div><button type="submit">Submit application</button></form>`,
  `const menu = document.getElementById("menu");
   for (const box of document.querySelectorAll("[role=combobox]")) {
     box.addEventListener("input", () => {
       menu.textContent = "Loading...";
       setTimeout(() => {
         if (box.id === "sch" && box.value === "Other") {
           menu.innerHTML = '<div role="option">Christian Brothers University</div><div role="option">Other</div>';
           menu.lastChild.onclick = () => { document.getElementById("one").textContent = "Other"; box.dataset.picked = "Other"; box.value = "Other"; menu.innerHTML = ""; };
         } else menu.textContent = "No options";
       }, 300);
     });
     box.addEventListener("blur", () => setTimeout(() => { if (!box.dataset.picked) box.value = ""; }, 100));
   }
   document.getElementById("f").addEventListener("submit", (e) => {
     e.preventDefault();
     fetch("/hit?what=submit&data=" + encodeURIComponent(JSON.stringify({ school: document.getElementById("sch").dataset.picked ?? "" })));
     ${THANKS}
   });`,
);

const VALUES = { "Are you eligible to work in the country where the job is located?": "Yes", "Will you now or in the future require sponsorship?": "No", "Phone code": "91", "Full name": "Testy", Email: "testy@example.com", Phone: "9876543210" };
const attempts = new Map([
  ["sentbefore", { jobId: "sentbefore", runId: "old", status: "sending", reason: "", updatedAt: "" }],
  ["looked", { jobId: "looked", runId: "old", status: "submitted", reason: "", updatedAt: "" }],
]);
const history = [];
const accounts = new Map();
const expired = [];
const readyAfter = [];
const ended = [];
const trail = [];
const takeovers = [];
const repairs = [];
const ok = (route, data) =>
  route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, data }) });

let runs = 0;
let hung = false;
function stubServer(route, url) {
  const req = route.request();
  const body = () => req.postDataJSON();
  if (url.pathname === "/queue") return ok(route, JOBS.filter((j) => !expired.includes(j.jobId)));
  if (url.pathname === "/attempts") return ok(route, [...attempts.values()]);
  if (url.pathname === "/jobs/upload/resume.pdf")
    return route.fulfill({ status: 200, contentType: "application/pdf", headers: { "content-disposition": 'attachment; filename="Resume.pdf"' }, body: "%PDF-1.4" });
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
      if (!accounts.has(host)) accounts.set(host, { host, email: "testy@example.com", password: PASSWORD, country: "India", firstName: "Testy", lastName: "T", phone: "+91 98765 43210", ready: host.includes("reset") || host.includes("gate") });
      return ok(route, accounts.get(host));
    }
    if (what === "account/renew") return accounts.set(host, { ...accounts.get(host), password: RENEWED, ready: false }), ok(route, accounts.get(host));
    if (what === "account/ready") return readyAfter.push([id, at_(id).some((h) => h.what === "verified")]), accounts.set(host, { ...accounts.get(host), ready: true }), ok(route, {});
    if (what === "verification")
      return ok(route, {
        code: host.includes("code") || at_("workday").some((h) => h.what === "verified") ? "481920" : null,
        // Only once it was asked for: an older email is never the one.
        link: host === "join.com" ? (hits.some((h) => h.what === "quick") ? JOIN_LINK : null) : host.includes("earlier") ? (body().older ? at("earlier", "/verify?t=1") : null) : host.includes("reset") ? (at_("reset").some((h) => h.what === "forgot") ? at("reset", "/newpass?t=1") : null) : host.includes("workday") ? `${WD}/activate?t=1` : host.includes("signup") ? at("signup", "/verify?t=1") : null,
      });
  }
  if (/\/repair$/.test(url.pathname)) {
    repairs.push(body());
    const code = body().fields.find((f) => f.label === "Phone code");
    return ok(route, { fixes: code ? [{ ref: code.ref, value: "0091" }] : [], why: "stub: four digits" });
  }
  if (/\/operate$/.test(url.pathname)) return takeovers.push(url.pathname), route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ ok: false, error: { code: "NO_KEY", message: "no key" } }) });
  if (/^\/plans\/gate\/navigate$/.test(url.pathname))
    return ok(route, { action: "login", ref: /^(\S+) \| \w+ \| Sign in\b/m.exec(body().outline)?.[1] ?? "", why: "stub: sign in first", cost: 0, spent: 0 });
  if (/^\/plans\/\w+\/navigate$/.test(url.pathname)) return ok(route, { action: url.pathname.includes("/upload/") ? "form" : "stuck", ref: "", why: "stub", cost: 0, spent: 0 });
  if (/^\/plans\/\w+\/page$/.test(url.pathname) && url.pathname.includes("/twice/") && body().screenshot && !route.waited) {
    route.waited = true;
    return setTimeout(() => stubServer(route, url), 10_000);
  }
  if (/^\/plans\/\w+\/page$/.test(url.pathname))
    return ok(route, {
      schemaHash: "x", jobCountry: null, summary: {}, add: [],
      entries: body().fields.map((f) => {
        if (f.kind === "file") return { ref: f.ref, label: f.label, section: "main", type: "file", required: true, actionClass: "auto", status: "fill", value: "Tailored resume (PDF from Job Ops)", optionValues: null, source: "jobops:tailored-pdf" };
        const pay = f.label.startsWith("Expected salary");
        const unsure = f.label.startsWith("Team size");
        const list = { School: "My Own College", Club: "Chess" }[f.label];
        const value = list ? list : unsure ? "12" : (VALUES[f.label] ?? null);
        return {
          ref: f.ref, label: f.label, section: "main", type: list || f.options?.length ? "select" : "text", ...(list ? { widget: "combobox", alternatives: f.label === "School" ? ["Other"] : [] } : {}), required: f.label !== "Club", actionClass: "auto",
          status: pay ? "needs-you" : value ? "fill" : "skip", value, optionValues: null, source: unsure ? "claude:haiku draft" : "bank:stub",
          ...(pay ? { reason: "No saved answer" } : {}),
          ...(unsure ? { check: "Not in your resume or saved answers: 12" } : {}),
        };
      }),
    });
  // Once, a request of the "silent server" job's run is never answered (seen live, 2026-12-14).
  if (url.pathname.startsWith("/trace") && !hung && body()?.events?.some((e) => e.jobId === "hung" && e.kind === "send")) return void (hung = true);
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
  if (url.pathname === "/hang") return;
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
  args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`, "--host-resolver-rules=MAP *.example 127.0.0.1, MAP *.myworkdayjobs.com 127.0.0.1, MAP www.arbeitnow.com 127.0.0.1, MAP join.com 127.0.0.1", "--ignore-certificate-errors"],
});
// Playwright closes pop-ups by itself unless somebody listens: here the extension has to.
context.on("page", (p) => p.on("dialog", () => {}));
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
  const sf = at_("sf").filter((h) => h.what === "signup").map((h) => h.data);
  check("SuccessFactors: one try fills every field, accepts the statement for your country, and never the job emails", sf.length === 1 && JSON.stringify(sf[0]) === JSON.stringify({ user: "testy@example.com", again: "testy@example.com", pwd: PASSWORD, pwd2: PASSWORD, first: "Testy", last: "T", tel: "9876543210", itu: "IN", home: "IN", news: false, dpcs: "7-IN" }) && status("sf") === "submitted", about("sf"));
  check("iCIMS: an email page an invisible captcha keeps shut is held as a captcha", status("icims") === "held" && /captcha/i.test(why("icims")), about("icims"));
  check("no confirmation: Submit clicked once, never again, and reported unconfirmed", submits("silent") === 1 && status("silent") === "unconfirmed", about("silent"));
  check("a captcha: held, nothing sent", submits("captcha") === 0 && status("captcha") === "held" && /captcha/i.test(why("captcha")), about("captcha"));
  check("no saved salary: held, nothing sent, Claude not asked", submits("salary") === 0 && status("salary") === "held" && /salary/i.test(why("salary")) && !takeovers.some((t) => t.includes("salary")), about("salary") + takeovers);
  check("an unverified claim in a draft: held, nothing sent", submits("unsure") === 0 && status("unsure") === "held", about("unsure"));
  check("an account you already have: one sign-in tried, then held", status("exists") === "held" && at_("exists").filter((h) => h.what === "signin").length === 1, about("exists"));
  const newpass = at_("reset").find((h) => h.what === "newpass")?.data;
  check("an account of yours from before: \"Forgot your password?\", the emailed link, a new password kept, signed in, sent", at_("reset").find((h) => h.what === "forgot")?.data?.email === "testy@example.com" && newpass?.p1 === RENEWED && newpass.p2 === RENEWED && at_("reset").filter((h) => h.what === "signin").map((h) => h.data?.p1).join() === [PASSWORD, RENEWED].join() && status("reset") === "submitted" && accounts.get("careers.reset.example")?.ready === true, about("reset"));
  check("a page that only says to sign in: Claude's \"Sign in\" opened, signed in, sent", at_("gate").some((h) => h.what === "signin") && status("gate") === "submitted", about("gate"));
  check("no new confirmation email: the earlier one's unopened link is opened, then signed in and sent", at_("earlier").some((h) => h.what === "verified") && status("earlier") === "submitted", about("earlier"));
  check("a code whose boxes come a moment after the page changed: entered, not taken for questions, and sent", at_("latecode").some((h) => h.what === "code-481920") && status("latecode") === "submitted", about("latecode"));
  const on = (host, what) => hits.filter((h) => h.host.startsWith(host) && h.what === what).length;
  check(
    "arbeitnow's form isn't taken as sent: JOIN's emailed link is opened, its steps filled, and its Submit sends once",
    on("www.arbeitnow.com", "quick") === 1 && on("join.com", "cv") === 1 && hits.find((h) => h.host.startsWith("join.com") && h.what === "next")?.data?.phone === "9876543210" && on("join.com", "submit") === 1 && status("join") === "submitted",
    about("join") + JSON.stringify(hits.filter((h) => /arbeitnow|join\.com/.test(h.host))),
  );
  check("a refused Submit isn't clicked again", submits("refused") === 1 && status("refused") === "unconfirmed", about("refused"));
  check("only the posting that says it's closed is expired; a dead link is held", JSON.stringify(expired) === '["closed"]' && status("dead") === "held", JSON.stringify(expired) + about("dead"));
  check("a job it may have sent before is never opened again", !opened.has("careers.sentbefore.example"));
  check("a job not on the list is never opened", !opened.has("careers.notasked.example"));
  check("\"sending\" is saved before every Submit", history.filter((h) => h.status === "sending").every((h) => h.submits === 0) && history.filter((h) => h.status === "sending").length === 18, JSON.stringify(history));
  check("marked applied only when confirmed", ended.filter((o) => o === "submitted").length === 14, JSON.stringify(ended));
  const wd = at_("workday");
  const wdMade = wd.find((h) => h.what === "signup")?.data;
  check("Workday: Apply Manually, sign in with email, makes the account with your email and the site's password", wdMade?.email === "testy@example.com" && wdMade.p1 === PASSWORD && wdMade.p2 === PASSWORD, about("workday"));
  check("Workday: opens the emailed link, enters the emailed code", wd.some((h) => h.what === "verified") && wd.some((h) => h.what === "code-481920"), about("workday"));
  check("Workday: the account counts as working only once confirmed", readyAfter.filter(([id]) => id === "workday").every(([, ok]) => ok) && readyAfter.filter(([id]) => id === "signup" || id === "workday").length === 2, JSON.stringify(readyAfter));
  check("Workday: fills My Information, goes on and submits once", wd.find((h) => h.what === "next")?.data?.name === "Testy" && submits("workday") === 1 && status("workday") === "submitted", about("workday"));
  check("a page Chrome never calls loaded is still filled and sent", submits("slow") === 1 && status("slow") === "submitted", about("slow"));
  check("a school the list doesn't have: Other; Enter never sends the form; an optional list it can't fill is left empty", submits("school") === 1 && at_("school")[0]?.data?.school === "Other" && status("school") === "submitted", about("school"));
  check("a server that never answers once: the run still ends and autopilot goes on", hung && status("hung") === "unconfirmed" && submits("hung") === 1, about("hung"));
  check("Apply comes before a job alert's email box; a late Next is waited for, and clicked once", submits("twice") === 1 && status("twice") === "submitted" && ["next", "alerts"].map((w) => at_("twice").filter((h) => h.what === w).length).join() === "1,0", about("twice"));
  check("a Continue that shows only after the page's own upload button: that button is used, no file window opens", at_("upload").map((h) => h.what).join() === "next,submit" && status("upload") === "submitted", about("upload"));
  const lateNexts = at_("late").filter((h) => h.what === "next").map((h) => h.data);
  check("a question that appears late is answered before going on", lateNexts[0]?.sponsor === "No", JSON.stringify(lateNexts));
  check("a page the site refuses: Claude says which field and value, the filler sets it, and it goes on", repairs.length === 1 && repairs[0].errors.some((e) => e.includes("4 digits")) && submits("late") === 1 && status("late") === "submitted", about("late") + JSON.stringify(repairs));
  check("no password or code in the trail", !JSON.stringify(trail).includes(PASSWORD) && !JSON.stringify(trail).includes("481920"));
  // Self-heal's look run (sidepanel.html?look=): the emailed link of an application already sent.
  if (!process.env.ONLY || process.env.ONLY.split(",").includes("looked")) {
    await worker.evaluate((link) => chrome.storage.local.set({ lookRun: { jobId: "looked", link } }), at("looked", `/finish/${LOOK_TOKEN}?t=${LOOK_TOKEN}`));
    const lookPanel = await context.newPage();
    lookPanel.on("pageerror", (e) => errors.push(String(e)));
    await lookPanel.goto(`chrome-extension://${new URL(worker.url()).host}/sidepanel.html?look=looked`);
    await lookPanel.getByText("Autopilot finished", { exact: false }).waitFor({ timeout: 300_000 });
    const lookedNext = at_("looked").find((h) => h.what === "next")?.data;
    check("a look run fills each step and goes on, stops before Submit, and leaves the job as sent", lookedNext?.phone === "9876543210" && submits("looked") === 0 && status("looked") === "submitted", about("looked"));
    check("a look run says where it stopped, and the emailed link's token isn't in the trail", trail.some((e) => e.jobId === "looked" && /Look run: stopped before/.test(e.message)) && !JSON.stringify(trail).includes(LOOK_TOKEN), JSON.stringify(trail.filter((e) => e.jobId === "looked").map((e) => e.message)));
    await lookPanel.close();
  }
  // The autopilot tab died mid-run (a crash, or Chrome unloaded it): the background script opens
  // the run again, and it goes on with the jobs that have no outcome yet.
  if (JOBS.some((j) => j.jobId === "notasked")) {
    await panel.close();
    await worker.evaluate(() => chrome.storage.local.set({ unattendedRun: { ids: "code,notasked", tabId: null, beat: Date.now() - 600_000, starts: { notasked: 1 } } }));
    const until = Date.now() + 180_000;
    while (status("notasked") !== "submitted" && Date.now() < until) await new Promise((r) => setTimeout(r, 1_000));
    check("a run that died is opened again by itself and goes on", status("notasked") === "submitted" && submits("notasked") === 1 && submits("code") <= 1, about("notasked"));
  }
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
