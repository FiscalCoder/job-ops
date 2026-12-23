import { expect, it } from "vitest";
import { frameSpot, fromFrame } from "../src/fill/code-page";
import { RunController } from "../src/fill/controller";

/**
 * An embedded form's emailed code after Submit went unseen: the page-wide look (the page and its
 * first five frames) didn't reach the form's frame, so the run held on "Required and still empty:
 * Security code". When that look finds nothing, the same pass is tried from the form's own frame.
 */

type Fake = { url: () => string; parentFrame: () => Fake | null; childFrames: () => Fake[]; detached: boolean };
const frame = (url: string, parent: Fake | null = null): Fake => {
  const made: Fake = { url: () => url, parentFrame: () => parent, childFrames: () => [], detached: false };
  return made;
};

function setup(where: "deep" | "main", firstLook: "none" | "passed" = "none") {
  const main = frame("https://careers.acme.example/job");
  const others = [1, 2, 3, 4, 5, 6].map((n) => frame(`https://ads.example/${n}`, main));
  const wrap = frame("https://careers.acme.example/wrap", main);
  const form = frame("https://boards.board.example/acme/job_app?for=acme", wrap);
  main.childFrames = () => [...others, wrap];
  wrap.childFrames = () => [form];
  const page = { mainFrame: () => main, url: () => main.url() };
  const calls: { main: Fake; codeOnly?: boolean }[] = [];
  const help = {
    pass: async (seen: typeof page, _trace: unknown, options: { codeOnly?: boolean }) => {
      calls.push({ main: seen.mainFrame(), codeOnly: options.codeOnly });
      return seen.mainFrame() === form ? { kind: "passed" as const } : { kind: firstLook };
    },
  };
  const events: [string, string, unknown][] = [];
  const run = Object.assign(Object.create(RunController.prototype), {
    page,
    driver: { where: () => ({ page, frame: where === "deep" ? form : main }) },
    trace: { event: (kind: string, message: string, extra?: { data?: unknown }) => events.push([kind, message, extra?.data]) },
  });
  const go = async () => {
    const first = await help.pass(page, run.trace, { codeOnly: true });
    return run.passInForm(help, new Date(), () => false, first);
  };
  return { go, calls, events, form, main };
}

it("passes a code in the form's own frame when the page-wide look found nothing", async () => {
  const { go, calls, events, form } = setup("deep");
  await expect(go()).resolves.toEqual({ kind: "passed" });
  expect(calls.map((c) => c.main === form)).toEqual([false, true]);
  expect(calls[1]?.codeOnly).toBe(true);
  expect(events.map(([kind]) => kind)).toEqual(["code-frame"]);
  expect(events[0]?.[1]).toContain("2 frame(s) deep, 7 frame(s) on the page, not read by the page-wide look");
});

it("adds nothing when the form is the page itself, or the page-wide look already passed", async () => {
  const onPage = setup("main");
  await expect(onPage.go()).resolves.toEqual({ kind: "none" });
  expect(onPage.calls).toHaveLength(1);
  const passed = setup("deep", "passed");
  await expect(passed.go()).resolves.toEqual({ kind: "passed" });
  expect(passed.calls).toHaveLength(1);
  expect(passed.events).toEqual([]);
});

it("the frame's view is the page's own, but for where it starts", () => {
  class Tab {
    #keys = "keyboard";
    readonly main = frame("https://careers.acme.example/job");
    get keyboard() {
      return this.#keys;
    }
    mainFrame() {
      return this.main;
    }
    url() {
      return `${this.#keys}:${this.main.url()}`;
    }
  }
  const tab = new Tab();
  const inner = frame("https://boards.board.example/acme", tab.main);
  const view = fromFrame(tab as never, inner as never) as unknown as Tab;
  expect(view.mainFrame()).toBe(inner);
  expect(view.keyboard).toBe("keyboard");
  expect(view.url()).toBe("keyboard:https://careers.acme.example/job");
  expect(frameSpot(tab as never, inner as never)).toEqual({ depth: 1, siblings: 0, read: false });
});
