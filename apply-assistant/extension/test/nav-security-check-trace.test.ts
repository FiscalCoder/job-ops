import { afterEach, describe, expect, it, vi } from "vitest";
import type { NavPage } from "../src/autopilot/nav-page";
import { captureDom } from "../src/trace/dom";

/**
 * A page whose title kept the words of a check for robots ("Just a moment...") for every read was
 * held as a captcha, and nothing showed what it was: a real check, or a page that never finished
 * drawing. The hold is unchanged, but it now leaves one event with what tells them apart (whether
 * the page changed between reads, the tab's visibility, focus, loading and drawing, its frames'
 * sites) and the page's snapshot.
 */

const URL_ = "https://jobs.board.example/apply/1234";

const nav = (over: Partial<NavPage> = {}): NavPage => ({
  url: URL_,
  title: "Just a moment...",
  closed: null,
  form: false,
  login: false,
  apply: [],
  outline: "",
  text: "Just a moment... Checking your browser before you go on.",
  fingerprint: `${URL_}|0|56|Just a moment...`,
  embeds: [],
  ...over,
});

const STATE = {
  visibility: "visible",
  focused: true,
  readyState: "complete",
  sinceLoadMs: 30_000,
  drawn: false,
  frames: ["challenge.widget.example"],
};

const tab = vi.hoisted(() => ({ page: null as unknown, state: null as unknown }));
vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => ({ pages: async () => [tab.page], disconnect: async () => undefined }),
  ExtensionTransport: { connectTab: async () => ({}) },
}));
vi.mock("../src/fill/controller", () => ({ waitForTabSettled: async () => undefined }));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));

const { findForm, securityCheckState } = await import("../src/autopilot/navigator");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function fakePage(read: NavPage) {
  const main = {
    url: () => URL_,
    childFrames: () => [],
    evaluate: async (fn: unknown) =>
      fn === captureDom
        ? { html: "<html><body>Just a moment...</body></html>", url: URL_, title: "", trimmed: false }
        : fn === securityCheckState
          ? tab.state
          : read,
  };
  return {
    mainFrame: () => main,
    url: () => URL_,
    screenshot: async () => "SHOT",
    emulateFocusedPage: async () => undefined,
    on: () => undefined,
  };
}

async function hold(read: NavPage) {
  tab.page = fakePage(read);
  vi.stubGlobal("chrome", {
    tabs: { get: async () => ({ id: 1, url: URL_, title: read.title }), query: async () => [], update: async () => ({}) },
  });
  const kept: { reason: string; html?: string | null; screenshot?: string | null }[] = [];
  const trace = {
    event: vi.fn(),
    snapshot: vi.fn(async (reason: string, capture: () => Promise<object>) => void kept.push({ reason, ...(await capture()) })),
  };
  vi.useFakeTimers();
  const run = findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}) },
    jobId: "job-1",
    trace,
    stopped: () => false,
  } as unknown as Parameters<typeof findForm>[1]);
  await vi.runAllTimersAsync();
  const outcome = await run;
  const lines = trace.event.mock.calls.map((c) => ({ message: String(c[1]), data: (c[2] as { data?: Record<string, unknown> })?.data }));
  return { outcome, lines, kept };
}

describe("a page held as a security check", () => {
  it("is still held, and leaves what tells a check for robots from a page still drawing", async () => {
    tab.state = STATE;
    const { outcome, lines, kept } = await hold(nav());
    expect(outcome).toMatchObject({ kind: "login", reason: "The site shows a security check (a captcha)" });
    const line = lines.find((l) => l.message.startsWith("Held as a security check"));
    expect(line?.message).toContain('"Just a moment" in its title');
    expect(line?.message).toContain("read 9 times, it stayed the same");
    expect(line?.message).toContain("visible, focused, not drawn within 1s, complete");
    expect(line?.message).toContain("frames from challenge.widget.example");
    expect(line?.data).toMatchObject({ url: URL_, reads: 9, changes: 0, state: STATE });
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ reason: "security check held: Just a moment", screenshot: "SHOT" });
    expect(kept[0]?.html).toContain("Just a moment");
  });

  it("says so when the tab's state can't be read, and the hold is the same", async () => {
    tab.state = null;
    const { outcome, lines } = await hold(nav({ title: "", text: "Verify you are human by completing the action below." }));
    expect(outcome).toMatchObject({ kind: "login", reason: "The site shows a security check (a captcha)" });
    const line = lines.find((l) => l.message.startsWith("Held as a security check"));
    expect(line?.message).toContain('"Verify you are human" in its text');
    expect(line?.message).toContain("the tab's state couldn't be read");
  });
});
