import { afterEach, describe, expect, it, vi } from "vitest";
import type { NavPage } from "../src/autopilot/nav-page";

/**
 * Some application forms make the account among their questions: email, a password typed twice,
 * then name, phone and the rest, with one Apply button for all. The navigator read the page as a
 * sign-in (a password box and "Already have an account? Sign in"), the sign-up typed the email
 * and password and found no button worded like making an account, and the job was held with
 * "No button to go on with". After that hold only, such a page now goes to the form's run.
 */

const FORM = "https://careers.acme.example/apply";
const NO_BUTTON = "No button to go on with on careers.acme.example";

const nav = (over: Partial<NavPage> = {}): NavPage => ({
  url: FORM,
  title: "Software Developer",
  closed: null,
  form: false,
  fields: 10,
  login: true,
  apply: [{ ref: "e3", text: "Apply" }],
  outline: "e1 | link | Sign in | https://careers.acme.example/login\ne3 | button | Apply",
  text: "Already have an account? Sign in. Email Address Choose Password First Name Apply",
  fingerprint: "",
  embeds: [],
  ...over,
});

const fakePage = (read: NavPage) => {
  const main = { url: () => FORM, childFrames: () => [], evaluate: async () => read };
  return {
    mainFrame: () => main,
    url: () => FORM,
    screenshot: async () => "SHOT",
    emulateFocusedPage: async () => undefined,
    on: () => undefined,
  };
};

const tab = vi.hoisted(() => ({ page: null as unknown }));
vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => ({ pages: async () => [tab.page], disconnect: async () => undefined }),
  ExtensionTransport: { connectTab: async () => ({}) },
}));
vi.mock("../src/fill/controller", () => ({ waitForTabSettled: async () => undefined }));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));

const { accountInForm, findForm } = await import("../src/autopilot/navigator");

afterEach(() => vi.unstubAllGlobals());

async function run(read: NavPage, reason: string) {
  tab.page = fakePage(read);
  vi.stubGlobal("chrome", {
    tabs: { get: async () => ({ id: 1, url: FORM, title: read.title }), query: async () => [], update: async () => ({}) },
  });
  const trace = { event: vi.fn(), snapshot: vi.fn(async () => undefined) };
  const passWall = vi.fn(async () => ({ kind: "held" as const, reason }));
  const outcome = await findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}) },
    jobId: "job-1",
    trace,
    stopped: () => false,
    passWall,
  } as unknown as Parameters<typeof findForm>[1]);
  return { outcome, trace, passWall };
}

describe("an application form that makes the account among its questions", () => {
  it("goes to the form's run once the sign-up typed the email and password and found no button", async () => {
    const { outcome, trace, passWall } = await run(nav(), NO_BUTTON);
    expect(passWall).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ kind: "form", tabId: 1, url: FORM });
    const told = trace.event.mock.calls.find(([, message]) => /application form itself/.test(String(message)));
    expect(told?.[0]).toBe("navigate");
    expect(told?.[2]).toMatchObject({ data: { reason: NO_BUTTON, fields: 10 } });
    // Not held: no "sign-in held" page is kept.
    expect(trace.snapshot).not.toHaveBeenCalled();
  });

  it("every other hold stays a hold: no Apply, only an account's boxes, or another reason", async () => {
    for (const [read, reason] of [
      [nav({ apply: [] }), NO_BUTTON],
      [nav({ fields: 4 }), NO_BUTTON],
      [nav(), "careers.acme.example wants a sign-in and shows no way to make an account"],
      [nav(), "careers.acme.example didn't accept the new account"],
    ] as const) {
      const { outcome } = await run(read, reason);
      expect(outcome).toMatchObject({ kind: "login", reason });
    }
  });

  it("is only for a page read as a sign-in that isn't closed", () => {
    expect(accountInForm(nav(), NO_BUTTON)).toBe(true);
    expect(accountInForm(nav({ login: false }), NO_BUTTON)).toBe(false);
    expect(accountInForm(nav({ closed: "no longer available" }), NO_BUTTON)).toBe(false);
    expect(accountInForm(nav({ fields: undefined }), NO_BUTTON)).toBe(false);
  });
});
