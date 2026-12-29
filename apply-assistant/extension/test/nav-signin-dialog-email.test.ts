import { afterEach, describe, expect, it, vi } from "vitest";
import type { NavPage } from "../src/autopilot/nav-page";

/**
 * A job page whose Apply opens a sign-in dialog over it that asks only for an email first (no
 * password box yet). Claude answered "login", but the email box alone made the navigator take the
 * page for the form's first page (Oracle's): the run filled the dialog's email, took the job page's
 * own Apply behind it for Submit, the application ended "unconfirmed", and Apply was saved as the
 * site's way to the form. With the Apply already clicked still on the page, Claude's answer stands.
 */

const JOB = "https://careers.example.com/jobs/123";
const EMAIL_PAGE = "https://careers.example.com/jobs/123/apply/email";

const nav = (over: Partial<NavPage> = {}): NavPage => ({
  url: JOB,
  title: "Software Engineer",
  closed: null,
  form: false,
  fields: 0,
  login: false,
  apply: [{ ref: "e2", text: "Apply" }],
  outline: "e1 | link | Example Careers | https://careers.example.com/\ne2 | button | Apply",
  text: "Software Engineer About the role Apply",
  fingerprint: `${JOB}|0|38`,
  embeds: [],
  ...over,
});

/** The page before Apply, and what Apply leads to. Every other read in the page answers like the email-only check. */
const fakePage = (before: NavPage, after: NavPage) => {
  let clicked = false;
  const main = {
    url: () => (clicked ? after.url : before.url),
    childFrames: () => [],
    click: async () => {
      clicked = true;
    },
    evaluate: async (fn: { name?: string }) => {
      if (fn.name === "readNavPage") return clicked ? after : before;
      if (fn.name === "describe") return { text: "Apply", href: "" };
      if (fn.name === "clickFacts") return null;
      return true;
    },
  };
  return {
    mainFrame: () => main,
    url: () => main.url(),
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

const { findForm } = await import("../src/autopilot/navigator");

afterEach(() => vi.unstubAllGlobals());

async function run(before: NavPage, after: NavPage, why: string) {
  tab.page = fakePage(before, after);
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url: (tab.page as { url: () => string }).url(), title: before.title }),
      query: async () => [],
      update: async () => ({}),
    },
  });
  const trace = { event: vi.fn(), snapshot: vi.fn(async () => undefined) };
  const recordRecipe = vi.fn(async () => ({}));
  const navigate = vi.fn(async () => ({ action: "login" as const, ref: "", why, cost: 0, spent: 0 }));
  const outcome = await findForm(1, {
    client: { recipes: async () => [], recordRecipe, navigate },
    jobId: "job-1",
    trace,
    stopped: () => false,
    passWall: vi.fn(async () => ({ kind: "none" as const })),
  } as unknown as Parameters<typeof findForm>[1]);
  return { outcome, trace, recordRecipe, navigate };
}

describe("an email box in a sign-in dialog over the job's page", () => {
  it("keeps Claude's sign-in answer when the Apply already clicked still shows: not filled, not saved as the way", async () => {
    const dialog = nav({
      fields: 1,
      text: "Software Engineer About the role Apply Log in to apply Continue with Google Email Sign in Create an account",
      fingerprint: `${JOB}|1|99`,
    });
    const { outcome, trace, recordRecipe, navigate } = await run(nav(), dialog, "Clicking Apply opened a login dialog.");
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ kind: "login", url: JOB, reason: "Claude: Clicking Apply opened a login dialog." });
    expect(recordRecipe).not.toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
    const told = trace.event.mock.calls.find(([, message]) => /still shows/.test(String(message)));
    expect(told?.[0]).toBe("navigate");
    expect(told?.[2]).toMatchObject({ data: { url: JOB, apply: "Apply" } });
  }, 20_000);

  it("an email-first page with no Apply left on it is still the form's first page, saved as the way", async () => {
    const email = nav({ url: EMAIL_PAGE, apply: [], fields: 2, outline: "e1 | button | Next", text: "Email Address Next", fingerprint: `${EMAIL_PAGE}|2|18` });
    const { outcome, recordRecipe } = await run(nav(), email, "A candidate profile is made with an email first.");
    expect(outcome).toEqual({ kind: "form", tabId: 1, url: EMAIL_PAGE });
    expect(recordRecipe).toHaveBeenCalledWith(expect.objectContaining({ ok: true, steps: [{ action: "pick", value: "Apply" }] }));
  }, 20_000);
});
