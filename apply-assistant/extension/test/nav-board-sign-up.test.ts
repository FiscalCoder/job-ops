import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NAVIGATE_ACTIONS } from "../../server/src/claude/navigate";
import { type NavPage, readNavPage } from "../src/autopilot/nav-page";

/**
 * A click-through link landed on a job board's posting whose only buttons were "Log in to apply"
 * and "Sign up to apply". Claude answered that a sign-in is needed, with nothing to click, and the
 * job was held; unlike a "stuck" answer, the page wasn't kept, so the hold couldn't be looked at
 * or rebuilt afterwards. It is now kept the same way. The hold itself is as before.
 */

const OWN = "https://board.example.com/job/backend-engineer/1234567";
/** Claude's answer that a sign-in or an account is needed (neither click, form, closed nor stuck). */
const SIGN_IN = NAVIGATE_ACTIONS.filter((a) => !["click", "form", "closed", "stuck"].includes(a))[0];

// Plain code read no sign-in box and no Apply here (its sign-in flag is left unset, i.e. false).
const page = {
  url: OWN,
  title: "Backend Engineer",
  closed: null,
  form: false,
  apply: [],
  outline: "e1 | button | LOG IN TO APPLY\ne2 | button | SIGN UP TO APPLY",
  text: "Backend Engineer. LOG IN TO APPLY. SIGN UP TO APPLY",
  fingerprint: "posting",
  embeds: [],
} as unknown as NavPage;

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => ({
    pages: async () => [
      {
        mainFrame: () => ({
          childFrames: () => [],
          // The page itself, its markup when kept (read with a size cap), and no e-mail box.
          evaluate: async (fn: unknown, arg?: unknown) =>
            fn === readNavPage ? page : typeof arg === "number" ? { html: "<body>LOG IN TO APPLY</body>", url: OWN } : false,
          click: async () => undefined,
        }),
        url: () => OWN,
        screenshot: async () => "SHOT",
        emulateFocusedPage: async () => undefined,
        on: () => undefined,
      },
    ],
    disconnect: async () => undefined,
  }),
  ExtensionTransport: { connectTab: async () => ({}) },
}));
vi.mock("../src/fill/controller", () => ({ waitForTabSettled: async () => undefined }));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));

const { findForm } = await import("../src/autopilot/navigator");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url: OWN, title: "" }),
      query: async () => [{ id: 1 }],
      update: async () => ({}),
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function run(action: string, why: string) {
  const navigate = vi.fn(async () => ({ action, ref: "", why, cost: 0, spent: 0 }));
  const kept: string[] = [];
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    link: "https://go.example.com/api/v1/go/backend-engineer-acme-x1?src=web",
    trace: {
      event: () => undefined,
      snapshot: vi.fn(async (reason: string, capture: () => Promise<{ html: string | null }>) => {
        const { html } = await capture();
        kept.push(`${reason}${html ? "" : " (no page)"}`);
      }),
    },
    stopped: () => false,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(120_000);
  return { outcome: await found, navigate, kept };
}

it("Claude's sign-in answer with nothing to click keeps the page it was held on; the hold is as before", async () => {
  expect(SIGN_IN).toBeDefined();
  const why = "The board requires signing up to apply; no application form is shown.";
  const { outcome, navigate, kept } = await run(String(SIGN_IN), why);
  expect(navigate).toHaveBeenCalledOnce();
  expect(outcome).toMatchObject({ kind: SIGN_IN, url: OWN, reason: `Claude: ${why}` });
  expect(kept).toEqual([`Claude: sign-in held: ${why}`]);
});

it("a closed answer keeps no new page, and a stuck one only the page it kept before", async () => {
  const closed = await run("closed", "The posting was removed.");
  expect(closed.outcome).toMatchObject({ kind: "closed", reason: "Claude: The posting was removed." });
  expect(closed.kept.filter((r) => r.startsWith("Claude: sign-in held"))).toEqual([]);
  const stuck = await run("stuck", "Nothing to click.");
  expect(stuck.kept.filter((r) => r.startsWith("Claude: sign-in held"))).toEqual([]);
});
