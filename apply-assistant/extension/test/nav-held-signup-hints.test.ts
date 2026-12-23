// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NavPage } from "../src/autopilot/nav-page";
import { readSignupHints } from "../src/unattended/page-parts";

/**
 * A sign-in held as "wants a sign-in and shows no way to make an account", though the page held a
 * registration screen of its own (hidden, beside the sign-in). What switched to it was never seen:
 * worded otherwise, not a button or link readWall reads, in a frame, or drawn late. The page's
 * snapshot didn't reach the recordings. Such a hold now leaves one event listing what each frame
 * shows worded like a way to make an account, and why readWall didn't take it.
 */

const SIGNIN = "https://careers.acme.example/login?company=acme";

const SIGNIN_HTML = `
  <div id="screens" style="display:none">
    <form id="register"><input name="email"><input type="password" name="password"><input type="password" name="passwordRetype">
      <input type="submit" value="Register"></form>
  </div>
  <form id="login">
    <label>Email <input name="username"></label>
    <label>Password * <input type="password" id="password" name="password"></label>
    <a data-switch-screen="register">Don't have an account? Register here</a>
    <input type="submit" value="Sign In">
  </form>`;

const nav = (over: Partial<NavPage> = {}): NavPage => ({
  url: SIGNIN,
  title: "Sign In",
  closed: null,
  form: false,
  login: true,
  apply: [],
  outline: "",
  text: "Sign In",
  fingerprint: "",
  embeds: [],
  ...over,
});

const tab = vi.hoisted(() => ({ page: null as unknown }));
vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => ({ pages: async () => [tab.page], disconnect: async () => undefined }),
  ExtensionTransport: { connectTab: async () => ({}) },
}));
vi.mock("../src/fill/controller", () => ({ waitForTabSettled: async () => undefined }));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));

const { findForm } = await import("../src/autopilot/navigator");

beforeEach(() => {
  // jsdom lays nothing out: a box is on show unless it, or what holds it, isn't displayed.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const shown = !(this as HTMLElement).closest("[style*='display:none']");
    return { width: shown ? 50 : 0, height: shown ? 20 : 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) };
  });
  document.body.innerHTML = SIGNIN_HTML;
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function heldWith(reason: string) {
  const main = {
    url: () => SIGNIN,
    childFrames: () => [],
    // Read in this document: the sign-up's own reader runs for real.
    evaluate: async (fn: unknown) => (fn === readSignupHints ? readSignupHints() : nav()),
  };
  tab.page = {
    mainFrame: () => main,
    url: () => SIGNIN,
    screenshot: async () => "SHOT",
    emulateFocusedPage: async () => undefined,
    on: () => undefined,
  };
  vi.stubGlobal("chrome", {
    tabs: { get: async () => ({ id: 1, url: SIGNIN, title: "Sign In" }), query: async () => [], update: async () => ({}) },
  });
  const trace = { event: vi.fn(), snapshot: vi.fn(async () => undefined) };
  const outcome = await findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}) },
    jobId: "job-1",
    trace,
    stopped: () => false,
    passWall: async () => ({ kind: "held", reason }),
  } as unknown as Parameters<typeof findForm>[1]);
  return { outcome, trace };
}

describe("a sign-in held with no way to make an account found", () => {
  it("records what the page shows worded like one, and why it wasn't taken", async () => {
    const reason = "careers.acme.example wants a sign-in and shows no way to make an account";
    const { outcome, trace } = await heldWith(reason);
    expect(outcome).toMatchObject({ kind: "login", reason });
    const hint = trace.event.mock.calls.find(([, message]) => String(message).startsWith("Ways to make an account"));
    expect(hint?.[1]).toContain(`"Don't have an account? Register here" (a switches)`);
    const frames = (hint?.[2] as { data: { frames: { url: string; passwords: number; hints: { words: string; read: boolean; shown: boolean }[] }[] } }).data.frames;
    expect(frames[0]?.url).toBe(SIGNIN);
    expect(frames[0]?.passwords).toBe(1);
    // Shown first; the hidden screen's own button after it, marked so.
    expect(frames[0]?.hints[0]).toMatchObject({ words: "Don't have an account? Register here", shown: true, read: false, link: false });
    expect(frames[0]?.hints.some((h) => h.words === "Register" && !h.shown)).toBe(true);
  });

  it("says when nothing is worded as one", async () => {
    document.querySelector("a[data-switch-screen]")?.remove();
    document.querySelector("#screens")?.remove();
    const { trace } = await heldWith("careers.acme.example wants a sign-in and shows no way to make an account");
    expect(trace.event).toHaveBeenCalledWith(
      "navigate",
      "Ways to make an account on the sign-in it held on: nothing worded as one",
      expect.anything(),
    );
  });

  it("marks a sign-up readWall would have clicked, so a late one tells itself apart", () => {
    document.querySelector("#login")?.insertAdjacentHTML("beforeend", "<button type='button'>Create an account</button>");
    expect(readSignupHints().hints).toContainEqual(expect.objectContaining({ tag: "button", words: "Create an account", read: true }));
  });

  it("adds nothing to other holds", async () => {
    const { trace } = await heldWith("The site shows a captcha");
    expect(trace.event.mock.calls.some(([, message]) => String(message).startsWith("Ways to make an account"))).toBe(false);
  });
});
