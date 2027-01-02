// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { RunController } from "../src/fill/controller";
import { GenericDriver } from "../src/fill/generic-driver";
import { ACCOUNT_EXISTS, readSignInLink } from "../src/unattended/form-password";
import { passWall, type WallApi } from "../src/unattended/wall";

/**
 * Tesco (Avature) makes the account on its application form, and says only once the whole page is
 * right, on a page of its own, that the email has an account already. The run was held there as
 * "No Next or Submit button found"; the account gets a new password by email instead.
 */

const SAID = "An error has occurred Can't create user: There is an existing account with the email address you entered.";

describe("the site's words that you have an account", () => {
  it("as an error says it, never a form's own link to its sign-in", () => {
    expect(ACCOUNT_EXISTS.test(SAID)).toBe(true);
    expect(ACCOUNT_EXISTS.test("An account with this email address already exists.")).toBe(true);
    expect(ACCOUNT_EXISTS.test("This email is already registered")).toBe(true);
    expect(ACCOUNT_EXISTS.test("Already have an account? Sign in")).toBe(false);
    expect(ACCOUNT_EXISTS.test("An error has occurred. Please try again.")).toBe(false);
  });

  it("finds the site's own sign-in, with the job it's for", () => {
    document.body.innerHTML = `<a href="https://elsewhere.example/login">Log in</a><a href="/careers/Register">Register</a>
      <a href="/careers/Login?jobId=12">My profile</a>`;
    expect(readSignInLink()).toBe(`${location.origin}/careers/Login?jobId=12`);
    document.body.innerHTML = `<a href="/careers/Logout">Log out</a>`;
    expect(readSignInLink()).toBeNull();
  });
});

describe("an account that exists, its password not ours", () => {
  /** The site: what its page is now, and what each click on a marked button leads to. */
  const site = (refusal: string) => {
    const wall = { kind: null as string | null, fingerprint: "", message: "", captcha: false, sms: false, verify: false, signingIn: false, toSignup: false, toSignin: false, toReset: false };
    const pages = {
      signin: { ...wall, kind: "signin", fingerprint: "signin", toSignup: true, toReset: true },
      refused: { ...wall, kind: "signin", fingerprint: "signin", message: refusal, toSignup: true, toReset: true },
      forgot: { ...wall, kind: "email", fingerprint: "forgot" },
      mailed: { ...wall, fingerprint: "mailed", verify: true },
      choose: { ...wall, kind: "signup", fingerprint: "choose" },
      changed: { ...wall, fingerprint: "changed" },
      inside: { ...wall, fingerprint: "inside" },
    };
    let now: keyof typeof pages = "signin";
    let password = "";
    let theirs = "set by hand";
    const typed = () => ({ click: async () => void (password = ""), evaluate: async () => false });
    const go = {
      click: async () => {
        if (now === "forgot") now = "mailed";
        else if (now === "choose") { theirs = password; now = "changed"; }
        else now = password === theirs ? "inside" : "refused";
      },
    };
    const main = {
      url: () => "https://careers.example.com/Login?jobId=12",
      childFrames: () => [],
      evaluate: async () => pages[now],
      $$: async (css: string) =>
        /to-reset/.test(css) ? [{ click: async () => void (now = "forgot") }]
        : /password/.test(css) && now !== "forgot" ? [typed()]
        : /submit/.test(css) ? [go] : [],
    };
    const page = {
      mainFrame: () => main,
      url: main.url,
      goto: async (url: string) => void (now = /reset/.test(url) ? "choose" : "signin"),
      keyboard: { type: async (text: string) => void (password = text) },
    };
    return { page, at: () => now };
  };

  it.each(["Invalid username or password", ""])("is signed in to by a new password set from its email (refused with \"%s\")", async (refusal) => {
    const { page, at } = site(refusal);
    const account = { host: "careers.example.com", email: "a@example.com", password: "first", ready: false };
    const ready = vi.fn(async () => {});
    const api = {
      account: async () => account,
      accountReady: ready,
      renew: async () => ({ ...account, password: "second" }),
      verification: async () => ({ code: null, link: "https://careers.example.com/reset?t=1" }),
      note: () => {},
    } as unknown as WallApi;
    const result = await passWall(page as never, api, { since: new Date(), stopped: () => false, accountExists: true, timing: { settleMs: 20, mailPollMs: 1, mailWaitMs: 5 } });
    expect([result.kind, at(), ready.mock.calls]).toEqual(["passed", "inside", [["careers.example.com"]]]);
  });
});

describe("the run, told the account exists", () => {
  afterEach(() => vi.useRealTimers());

  const told = async (text: string, passed: { kind: string; reason?: string }, over: object = {}) => {
    vi.useFakeTimers();
    const went: string[] = [];
    const wizard = Object.assign(Object.create(GenericDriver.prototype), { findFormFrame: async () => true, step: async () => "Start", startOver: vi.fn() });
    const pass = vi.fn(async () => passed);
    const run = Object.assign(Object.create(RunController.prototype), {
      signInPage: "https://careers.example.com/Login?jobId=12", startUrl: "https://careers.example.com/Apply?jobId=12",
      state: { steps: [] }, problems: [], settledSteps: new Map([[1, {}]]), repaired: new Set(["Register"]), driver: wizard,
      page: { url: () => "https://careers.example.com/Error", evaluate: async () => text, goto: async (url: string) => void went.push(url) },
      trace: { event: () => {} }, hold: vi.fn(async () => {}), nextPage: vi.fn(async () => {}), ...over,
    });
    const done = run.signInInstead({ pass });
    await vi.runAllTimersAsync();
    return { run, went, pass, wizard, handled: await done };
  };

  it("signs in and begins the form again, once", async () => {
    const { run, went, pass, wizard, handled } = await told(SAID, { kind: "passed" });
    expect(handled).toBe(true);
    expect(went).toEqual(["https://careers.example.com/Login?jobId=12", "https://careers.example.com/Apply?jobId=12"]);
    expect(pass.mock.calls[0]?.at(2)).toMatchObject({ accountExists: true });
    expect([run.settledSteps.size, run.repaired.size, wizard.startOver.mock.calls.length]).toEqual([0, 0, 1]);
    expect(run.nextPage).toHaveBeenCalledWith("Start");
    expect(await run.signInInstead({ pass })).toBe(false);
  });

  it("holds with the sign-in's own reason, and leaves any other page alone", async () => {
    const held = await told(SAID, { kind: "held", reason: "The site shows a captcha" });
    expect(held.run.hold).toHaveBeenCalledWith("The site shows a captcha");
    expect(held.run.nextPage).not.toHaveBeenCalled();
    expect((await told("Something else went wrong", { kind: "passed" })).handled).toBe(false);
    expect((await told(SAID, { kind: "passed" }, { sent: true })).handled).toBe(false);
  });
});
