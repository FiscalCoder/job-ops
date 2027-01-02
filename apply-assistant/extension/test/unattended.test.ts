// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanEntry, Step } from "../src/fill/supervisor";
import { holdReason, overstatesDegree, SENSITIVE } from "../src/unattended/gate";
import { readOnward, readWall } from "../src/unattended/page-parts";

/** Unattended autopilot: what it may send, and how it reads sign-ups, codes and buttons. */

describe("a window that asks where you live before the sign-up (Microsoft)", () => {
  const ask = (words: string) => `<input type="text" aria-label="Search jobs"><div role="dialog"><p>${words}</p><div id="c">Country/region of residence</div>
    <input role="combobox" type="text" aria-labelledby="c" placeholder="Select a country"><button>Submit</button></div>`;
  it("is read as that, with its own box and button", () => {
    document.body.innerHTML = ask("Your process starts here when you sign-up and create a new account");
    expect(readWall()).toMatchObject({ kind: "country", submit: true });
    expect(document.querySelector("[data-ac-wall=country]")?.getAttribute("role")).toBe("combobox");
    expect(document.querySelector("[data-ac-wall=submit]")?.textContent).toBe("Submit");
  });
  it("its question whether recruiters may see your profile gets Yes, another question nothing", () => {
    const group = (n: string, about: string) => `<div role="radiogroup"><input type="radio" id="${n}y" aria-label="Yes, ${about}"><input type="radio" id="${n}n" aria-label="No, do not ${about}"></div>`;
    document.body.innerHTML = ask("Sign-up").replace("<button>", `${group("a", "allow Recruiting to see my profile as a potential match")}${group("b", "I hold a security clearance")}<button>`);
    expect(readWall().kind).toBe("country");
    expect([...document.querySelectorAll("[data-ac-wall=choice]")].map((r) => r.id)).toEqual(["ay"]);
  });
  it("its offers of emails aren't ticked, though their ids say consent", () => {
    document.body.innerHTML = ask("Sign-up").replace("<button>", '<div><input type="checkbox" id="campaign_consent" aria-label="Yes, I would like to receive electronic communications"></div><div><input type="checkbox" id="alerts_consent" aria-label="Yes, I would like to receive email notifications when new jobs open"></div><div><input type="checkbox" id="t" aria-label="I agree to the privacy notice"></div><button>');
    readWall();
    expect([...document.querySelectorAll("[data-ac-wall=terms]")].map((b) => b.id)).toEqual(["t"]);
  });
  it("an address form's country list isn't", () => {
    document.body.innerHTML = ask("Your address");
    expect(readWall().kind).toBeNull();
  });
});

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const size = this.closest("[hidden]") ? 0 : 200;
    return { width: size, height: size } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

const step = (label: string, entry: Partial<PlanEntry> = {}, more: Partial<Step> = {}): Step => ({
  seq: 1,
  state: "done",
  value: "x",
  entry: { ref: "r", label, section: "main", type: "text", required: true, actionClass: "auto", status: "fill", value: "x", optionValues: null, source: "bank:stub", ...entry },
  ...more,
});

describe("holdReason", () => {
  it("never sends without your resume, though the site calls it optional", () => {
    const resume = (label: string, state: Step["state"]) => step(label, { type: "file", source: "jobops:tailored-pdf", required: false }, { state });
    expect(holdReason([resume("Upload Resume", "skipped")], [])).toMatch(/resume/);
    expect(holdReason([resume("Upload Resume", "skipped"), resume("Resume/CV", "done")], [])).toBeNull();
    expect(holdReason([resume("Import your profile from resume", "skipped")], [])).toBeNull();
  });
  it("lets a sanctions answer from saved facts and an accepted declaration through, not Claude's guess", () => {
    expect(holdReason([step("Any of these apply (U.S. sanctions)?", { source: "rule:sanctions" })], [])).toBeNull();
    expect(holdReason([step("I confirm this information is true and correct", { source: "claude:haiku" })], [])).toBeNull();
    expect(holdReason([step("Any of these apply (U.S. sanctions)?", { source: "claude:haiku", status: "needs-you", value: null }, { operate: true })], [])).toMatch(/sanctions/);
  });

  it("never agrees for you to a policy on AI in applications, however it's titled", () => {
    for (const label of ["AI Policy for Application", "Our guidelines on artificial intelligence", "Statement on the use of AI", "I did not use ChatGPT for this application"]) expect(SENSITIVE.test(label), label).toBe(true);
    // Why Claude left it, when the title says nothing.
    expect(SENSITIVE.test("Please confirm Claude: Statement about AI use in this application is not settled by saved answers.")).toBe(true);
    for (const label of ["Which AI tools have you used?", "Describe an AI project you built", "Years of experience with AI/ML"]) expect(SENSITIVE.test(label), label).toBe(false);
  });

  it("sends a best estimate, but never one about pay or work rights", () => {
    const check = "Claude was unsure (35%) about Yes";
    expect(holdReason([step("Have you worked fully remote before?", { check })], [])).toBeNull();
    expect(holdReason([step("Is the salary range acceptable?", { check })], [])).toMatch(/salary/i);
  });

  it("sends a page whose other optional questions are empty", () => {
    expect(holdReason([step("Anything else?", { required: false, status: "fill" }, { state: "skipped" })], [])).toBeNull();
  });

  it("sends saved answers and drafts that passed the fact check", () => {
    expect(holdReason([step("Expected salary"), step("Why us?", { source: "claude:haiku draft" })], [])).toBeNull();
    expect(holdReason([step("Will you need sponsorship?", { source: "claude:haiku → bank:work.authorized_countries (90%)" })], [])).toBeNull();
  });

  it("sends Claude's sure answers on work rights, pay and health: they come from what you saved", () => {
    for (const label of ["Do you need visa sponsorship?", "Is this salary range acceptable?", "Do you have a disability?"])
      expect(holdReason([step(label, { source: "claude:haiku (95%): citizen of India" })], []), label).toBeNull();
  });

  it.each([
    ["a guessed visa answer", [step("Do you need visa sponsorship?", { source: "claude:haiku (40%)", check: "Claude was unsure (40%) about No" })], []],
    ["a criminal record answer nobody saved", [step("Have you been convicted of a felony?", { source: "claude:haiku", status: "needs-you", value: null })], []],
    ["a promise that no AI was used", [step("I agree to use only my own words; the use of AI will disqualify my application", { source: "claude:haiku", status: "needs-you", value: null }, { operate: true })], []],
    ["an asylum claim under a neutral question", [step("Please confirm which applies", { check: "Claude was unsure (40%) about it" }, { value: "Individual granted asylum in the U.S." })], []],
    ["an asylum claim Claude's takeover picked", [step("Please confirm which applies", { status: "needs-you", value: null }, { operate: true, value: ["Individual granted asylum in the U.S."] as never })], []],
    ["an unverified claim", [step("Team size", { check: "Not in your resume: 12" })], []],
    ["a required field left empty", [step("Notice period", {}, { state: "skipped" })], []],
    ["an optional written question nobody got to", [step("Describe a system you designed", { required: false, status: "needs-you", value: null, reason: "Claude's budget is spent" }, { state: "skipped" })], []],
    ["a problem on the page", [], ["Phone is not valid"]],
  ] as const)("holds %s", (_what, steps, problems) => {
    expect(holdReason(steps, problems)).not.toBeNull();
  });
});

it("takes a Master's as the closest to a diploma, never a doctorate", () => {
  const degree = step("Degree", {}, { value: "PG Diploma" });
  expect(overstatesDegree(degree, "Doctor of Philosophy")).toBe(true);
  for (const higher of ["Ph.D", "PhD", "Doctorate"]) expect(overstatesDegree(degree, higher), higher).toBe(true);
  for (const fine of ["Master of Science", "M.Tech", "B.Com", "PG Diploma", "Other", "Some college"]) expect(overstatesDegree(degree, fine), fine).toBe(false);
  expect(overstatesDegree(degree, "Post Graduate Diploma (Masters level)")).toBe(false);
  expect(overstatesDegree(degree, "Other")).toBe(false);
  expect(overstatesDegree(step("Degree", {}, { value: "Master of Arts" }), "Master of Arts")).toBe(false);
});

describe("readWall", () => {
  const read = (html: string) => {
    document.body.innerHTML = html;
    return readWall();
  };

  it("an application form that also makes an account is no sign-up page (Avature)", () => {
    const passwords = `<input type="password"><input type="password"><button>Continue</button>`;
    const fields = Array.from({ length: 11 }, (_, i) => `<label>Detail ${i} <input type="text"></label>`).join("");
    expect(read(`<label>Email <input type="email"></label>${fields}${passwords}`).kind).toBeNull();
    // A sign-up that asks for your name, phone and country is still one.
    expect(read(`<label>Email <input type="email"></label><label>First name <input></label><label>Last name <input></label><label>Phone <input type="tel"></label><label>City <input></label>${passwords}`).kind).toBe("signup");
  });

  it("tells signing up from signing in, and finds the way between them", () => {
    const pair = `<input type="email"><input type="password">`;
    expect(read(`${pair}<input type="password"><button>Create Account</button><button>Sign In</button>`)).toMatchObject({ kind: "signup", toSignin: true, submit: true });
    expect(read(`${pair}<button>Sign In</button><a href="/new">Create Account</a>`)).toMatchObject({ kind: "signin", toSignup: true, submit: true });
    expect(document.querySelector("[data-ac-wall='submit']")?.textContent).toBe("Sign In");
  });

  it("a sign-in's \"Forgot your password?\", the page asking where to send the link, and the one setting the new password", () => {
    expect(read(`<input type="email"><input type="password"><button>Sign In</button><a href="/forgot">Forgot your password?</a>`)).toMatchObject({ kind: "signin", toReset: true });
    expect(document.querySelector("[data-ac-wall='to-reset']")?.textContent).toBe("Forgot your password?");
    expect(read(`<input type="email"><input type="password"><button>Sign In</button>`).toReset).toBe(false);
    expect(read(`<h1>Forgot password</h1><label>Email <input type="email"></label><button>Reset Password</button>`)).toMatchObject({ kind: "email", submit: true });
    expect(read(`<p>We sent you a password reset link.</p>`)).toMatchObject({ kind: null, verify: true });
    expect(read(`<label>New password <input type="password"></label><label>Confirm new password <input type="password"></label><button>Set new password</button>`)).toMatchObject({ kind: "signup", submit: true });
  });

  it("agrees to terms only", () => {
    read(`<input type="email"><input type="password"><input type="password"><button>Sign up</button>
      <label><input type="checkbox" id="t">I agree to the terms</label><label><input type="checkbox" id="m">I agree to marketing emails</label>`);
    expect([...document.querySelectorAll("[data-ac-wall='terms']")].map((b) => b.id)).toEqual(["t"]);
    read(`<input type="email"><input type="password"><input type="password"><button>Create Account</button>
      <label><input type="checkbox" id="c">Check the box to confirm you wish to move forward with creating an account with Acme</label>`);
    expect([...document.querySelectorAll("[data-ac-wall='terms']")].map((b) => b.id)).toEqual(["c"]);
  });

  it("ticks the box a site needs to make the account, whatever it says (Workday at Comcast and Caterpillar)", () => {
    const pair = `<input type="email"><input type="password"><input type="password"><button>Create Account</button>`;
    const terms = () => [...document.querySelectorAll("[data-ac-wall='terms']")].map((b) => b.id);
    read(`${pair}<div><input type="checkbox" id="w" data-automation-id="createAccountCheckbox"></div><label for="w">Yes</label>`);
    expect(terms()).toEqual(["w"]);
    read(`${pair}<div><input type="checkbox" id="e" aria-invalid="true"></div><label for="e">I accept</label>`);
    expect(terms()).toEqual(["e"]);
    read(`${pair}<div><input type="checkbox" id="y"></div><label for="y">Yes</label>`);
    expect(terms()).toEqual([]);
    read(`${pair}<label><input type="checkbox" id="m" aria-invalid="true">Send me marketing emails</label>`);
    expect(terms()).toEqual([]);
  });

  it("a name, address or phone box marked one-time-code only to keep autofill out is no code (PayPal)", () => {
    const box = (label: string) => `<label>${label} <input autocomplete="one-time-code"></label>`;
    expect(read(`${["Given Name(s)", "Address Line 1", "City", "Postal Code", "Phone Number"].map(box).join("")}<button>Submit application</button>`).kind).toBeNull();
    expect(read(`${box("Enter the code we sent to your email")}<button>Verify</button>`)).toMatchObject({ kind: "code", codeBoxes: 1 });
    expect(read(`<input autocomplete="one-time-code"><button>Verify</button>`)).toMatchObject({ kind: "code", codeBoxes: 1 });
  });

  it("finds a code's boxes, never a postal code's, and tells a text message", () => {
    expect(read(`<p>We emailed you a code</p><input aria-label="Verification code"><button>Verify</button>`)).toMatchObject({ kind: "code", sms: false, codeBoxes: 1 });
    expect(read(`<p>Code sent to your phone ***12</p>${'<input maxlength="1">'.repeat(6)}`)).toMatchObject({ kind: "code", sms: true, codeBoxes: 6 });
    expect(read(`<input aria-label="Postal code"><input aria-label="Name">`).kind).toBeNull();
  });

  it("Workday's first choice of ways to sign in: the email one, not the header's or Google's", () => {
    const html = `<header><button>Sign In</button></header><li data-automation-id="progressBarActiveStep">Create Account/Sign In</li>
      <button>Sign in with Google</button><button>Sign in with email</button>`;
    expect(read(html)).toMatchObject({ kind: "method", submit: true, signingIn: true });
    expect(document.querySelector("[data-ac-wall='submit']")?.textContent).toBe("Sign in with email");
    expect(read(`${html}<input type="email"><input type="password"><button>Sign In</button>`).kind).toBe("signin");
  });

  it("an application form, a job alert box and a plain page are no wall", () => {
    expect(read(`<input name="name"><input type="email"><input type="file"><button>Next</button>`).kind).toBeNull();
    expect(read(`<p>Get job alerts</p><input type="email"><button>Submit</button>`).kind).toBeNull();
    expect(read(`<h1>Engineer</h1><button>Apply now</button>`).kind).toBeNull();
  });
});

describe("readOnward", () => {
  const read = (html: string) => {
    document.body.innerHTML = html;
    return readOnward();
  };
  const fields = `<input name="a">`;

  it("Submit on the last page, Next before it, and Next when both show", () => {
    expect(read(`<form>${fields}<button>Submit application</button></form>`)).toMatchObject({ kind: "submit", disabled: false });
    expect(read(`<form>${fields}<button>Save and Continue</button></form>`)).toMatchObject({ kind: "next" });
    expect(read(`<form>${fields}<button>Next →</button><button>Submit</button></form>`)).toMatchObject({ kind: "next", text: "Next" });
    expect(read(`<button>Next</button><form>${fields}<button disabled>Submit</button></form>`)).toMatchObject({ kind: "submit", disabled: true });
  });

  it("a Next in a part that stayed closed, only when asked and only with its field filled; never a Submit", () => {
    const closed = (button: string, value: string) => {
      document.body.innerHTML = `<form><input id="cv" value="${value}">${button}</form>`;
      const el = document.querySelector("button");
      if (el) el.getBoundingClientRect = () => ({ width: 0, height: 0 }) as DOMRect;
    };
    closed("<button>Continue</button>", "cv.pdf");
    expect(readOnward()).toBeNull();
    expect(readOnward(true)).toMatchObject({ kind: "next", hidden: true });
    closed("<button>Continue</button>", "");
    expect(readOnward(true)).toBeNull();
    closed("<button>Submit application</button>", "cv.pdf");
    expect(readOnward(true)).toBeNull();
  });

  it("never another site's apply, a draft or Back", () => {
    expect(read(`<form>${fields}<button>Apply with LinkedIn</button><button>Save as draft</button><button>Back</button></form>`)).toBeNull();
  });
});
