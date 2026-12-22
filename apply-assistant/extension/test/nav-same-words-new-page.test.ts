import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type NavPage, readNavPage } from "../src/autopilot/nav-page";

/**
 * A company's page embeds a hosted careers list in a frame; its "Apply now" does nothing when
 * clicked, so its link is opened: the posting's own page, with its own "Apply now". That button
 * was never clicked, but its words were (on the company's page), so plain code skipped it and
 * Claude, seeing "Apply now" already clicked in the history, called it stuck. When Claude is
 * stuck, an Apply button whose words were only clicked on other pages is clicked once here.
 */

const COMPANY = "https://www.acme.example/about/acme";
const POSTING = "https://acme.jobs.example/acme/job_posting/backend-developer-1";
const FORM = "https://acme.jobs.example/acme/job_posting/backend-developer-1/apply";

const nav = (over: Partial<NavPage> = {}): NavPage => ({
  url: COMPANY,
  title: "Acme",
  closed: null,
  form: false,
  login: false,
  apply: [],
  outline: "",
  text: "",
  fingerprint: "",
  embeds: [],
  ...over,
});

/** dead: the posting's Apply now does nothing and has no link. */
const state = vi.hoisted(() => ({ url: "", clicked: [] as string[], dead: false }));

interface FakeFrame {
  childFrames: () => FakeFrame[];
  evaluate: (fn: unknown, ...args: unknown[]) => Promise<unknown>;
  click: (selector: string) => Promise<void>;
}
/** A frame whose marks are given as text and link; a click on one may go somewhere. */
const frame = (
  read: NavPage,
  marks: Record<string, { text: string; href: string; goes?: string }> = {},
  children: FakeFrame[] = [],
): FakeFrame => ({
  childFrames: () => children,
  evaluate: async (fn, mark) => (fn === readNavPage ? read : (marks[String(mark)] ?? null)),
  click: async (selector) => {
    const mark = selector.match(/"(e\d+)"/)?.[1] ?? "";
    state.clicked.push(`${state.url} ${mark}`);
    const goes = marks[mark]?.goes;
    if (goes) state.url = goes;
  },
});

function pageNow() {
  const main =
    state.url === COMPANY
      ? frame(nav({ text: "About Acme" }), {}, [
          // The list's "Apply now" does nothing when clicked (no "goes"), but its link leads to the posting.
          frame(nav({ url: "https://acme.jobs.example/acme/acme", apply: [{ ref: "e2", text: "Apply now" }] }), {
            e2: { text: "Apply now", href: POSTING },
          }),
        ])
      : state.url === POSTING
        ? frame(nav({ url: POSTING, title: "Backend Developer", apply: [{ ref: "e2", text: "Apply now" }], fingerprint: "posting" }), {
            e2: { text: "Apply now", href: "", ...(state.dead ? {} : { goes: FORM }) },
          })
        : frame(nav({ url: FORM, form: true, fields: 6 }));
  return { mainFrame: () => main, url: () => state.url, screenshot: async () => "SHOT", emulateFocusedPage: async () => undefined, on: () => undefined };
}

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  // The tab's page as it is at each read (a click may have moved it on).
  connect: async () => ({ pages: async () => [{ ...pageNow(), mainFrame: () => pageNow().mainFrame() }], disconnect: async () => undefined }),
  ExtensionTransport: { connectTab: async () => ({}) },
}));
vi.mock("../src/fill/controller", () => ({ waitForTabSettled: async () => undefined }));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));

const { findForm } = await import("../src/autopilot/navigator");

beforeEach(() => {
  vi.useFakeTimers();
  state.url = COMPANY;
  state.clicked = [];
  state.dead = false;
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url: state.url, title: "" }),
      query: async () => [{ id: 1 }],
      update: async (_id: number, change: { url?: string }) => {
        if (change.url) state.url = change.url;
        return {};
      },
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("clicks the posting's own Apply now when Claude is stuck because the same words were clicked on the page before", async () => {
  const navigate = vi.fn(async () => ({
    action: "stuck",
    ref: "",
    why: "The only Apply now link already failed.",
    cost: 0,
    spent: 0,
  }));
  const events: string[] = [];
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    trace: { event: (_kind: string, message: string) => void events.push(message), snapshot: vi.fn() },
    stopped: () => false,
    link: COMPANY,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(60_000);
  const outcome = await found;
  expect(outcome).toMatchObject({ kind: "form", url: FORM });
  expect(state.clicked).toEqual([`${COMPANY} e2`, `${POSTING} e2`]);
  expect(navigate).toHaveBeenCalledOnce();
  expect(events.filter((e) => e.startsWith('Clicked "Apply now"'))).toEqual([
    `Clicked "Apply now" (plain code) → nothing changed, so its link was opened: ${POSTING}`,
    `Clicked "Apply now" (plain code: its words were clicked on another page only) → now on ${FORM}`,
  ]);
});

it("still holds when Claude is stuck and the page's Apply was already clicked on this same page", async () => {
  // The posting's Apply now does nothing and has no link: clicked once, then Claude's stuck stands.
  state.url = POSTING;
  state.dead = true;
  const navigate = vi.fn(async () => ({ action: "stuck", ref: "", why: "Nothing else to click.", cost: 0, spent: 0 }));
  const found = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-2",
    trace: { event: () => undefined, snapshot: vi.fn() },
    stopped: () => false,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.advanceTimersByTimeAsync(60_000);
  const outcome = await found;
  expect(outcome).toMatchObject({ kind: "stuck", reason: "Claude: Nothing else to click." });
  expect(state.clicked).toEqual([`${POSTING} e2`]);
  expect(navigate).toHaveBeenCalledOnce();
});
