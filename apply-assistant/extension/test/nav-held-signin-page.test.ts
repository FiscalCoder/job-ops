import { afterEach, describe, expect, it, vi } from "vitest";
import type { NavPage } from "../src/autopilot/nav-page";
import { captureDom } from "../src/trace/dom";

/**
 * A sign-in autopilot couldn't get past ("wants a sign-in and shows no way to make an account")
 * left nothing but its reason: no page is saved before the form's run starts, so what the sign-in
 * offered (a way to make an account worded otherwise, or in another site's frame) was never seen.
 * The page is now kept in the trace before the tab is let go: the frame with the password box,
 * and the tab's picture.
 */

const SIGNIN = "https://careers.acme.example/signin?next=apply";
const WIDGET = "https://id.widget.example/auth/signin";
const WIDGET_HTML =
  '<html><body><input type="email" name="account"><input type="password" name="password"><button>Sign In</button><a href="/create">Create your Example ID</a></body></html>';
const MAIN_HTML = '<html><body><h1>Sign in to apply</h1><iframe src="https://id.widget.example/auth/signin"></iframe></body></html>';

const nav = (over: Partial<NavPage> = {}): NavPage => ({
  url: SIGNIN,
  title: "Sign in",
  closed: null,
  form: false,
  login: false,
  apply: [],
  outline: "",
  text: "Sign in to apply",
  fingerprint: "",
  embeds: [],
  ...over,
});

interface FakeFrame {
  url: () => string;
  childFrames: () => FakeFrame[];
  evaluate: (fn: unknown) => Promise<unknown>;
}
const frame = (url: string, html: string, read: NavPage, children: FakeFrame[] = []): FakeFrame => ({
  url: () => url,
  childFrames: () => children,
  evaluate: async (fn) => (fn === captureDom ? { html, url, title: "", trimmed: false } : read),
});
const fakePage = (main: FakeFrame) => ({
  mainFrame: () => main,
  url: () => main.url(),
  screenshot: async () => "SHOT",
  emulateFocusedPage: async () => undefined,
  on: () => undefined,
});

const tab = vi.hoisted(() => ({ page: null as unknown }));
vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", () => ({
  connect: async () => ({ pages: async () => [tab.page], disconnect: async () => undefined }),
  ExtensionTransport: { connectTab: async () => ({}) },
}));
vi.mock("../src/fill/controller", () => ({ waitForTabSettled: async () => undefined }));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));

const { findForm, heldSignInCapture } = await import("../src/autopilot/navigator");

afterEach(() => vi.unstubAllGlobals());

async function held(page: unknown) {
  tab.page = page;
  vi.stubGlobal("chrome", {
    tabs: { get: async () => ({ id: 1, url: SIGNIN, title: "Sign in" }), query: async () => [], update: async () => ({}) },
  });
  const kept: { reason: string; html?: string | null; url?: string | null; screenshot?: string | null }[] = [];
  const trace = {
    event: vi.fn(),
    snapshot: vi.fn(async (reason: string, capture: () => Promise<object>) => void kept.push({ reason, ...(await capture()) })),
  };
  const reason = "id.widget.example wants a sign-in and shows no way to make an account";
  const outcome = await findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}) },
    jobId: "job-1",
    trace,
    stopped: () => false,
    passWall: async () => ({ kind: "held", reason }),
  } as unknown as Parameters<typeof findForm>[1]);
  return { outcome, kept, reason };
}

describe("a sign-in autopilot couldn't get past", () => {
  it("keeps the sign-in's own frame and the tab's picture in the trace before holding", async () => {
    const widget = frame(WIDGET, WIDGET_HTML, nav({ url: WIDGET, login: true }));
    const { outcome, kept, reason } = await held(fakePage(frame(SIGNIN, MAIN_HTML, nav(), [widget])));
    expect(outcome).toMatchObject({ kind: "login", reason });
    expect(kept).toHaveLength(1);
    expect(kept[0]?.reason).toBe(`sign-in held: ${reason}`);
    expect(kept[0]?.url).toBe(WIDGET);
    expect(kept[0]?.html).toContain("Create your Example ID");
    expect(kept[0]?.screenshot).toBe("SHOT");
  });

  it("keeps the page itself when no frame shows a password box, and a frame that can't be read doesn't stop it", async () => {
    const broken: FakeFrame = { url: () => WIDGET, childFrames: () => [], evaluate: async () => Promise.reject(new Error("detached")) };
    const main = frame(SIGNIN, '<html><body><input type="email"><button>Continue</button></body></html>', nav({ login: true }), [broken]);
    const got = await heldSignInCapture(fakePage(main) as never)();
    expect(got.url).toBe(SIGNIN);
    expect(got.html).toContain("Continue");
    expect(got.screenshot).toBe("SHOT");
  });
});
