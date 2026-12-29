// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://careers.example.com/acme/1234-software-engineer"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findQuotesOnPage, readNavPage } from "../src/autopilot/nav-page";

/**
 * A removed posting's notice written with a typographic apostrophe ("You can’t view this job",
 * "Position couldn’t be found"): the closed patterns spell only the straight one, so plain code
 * read no closed wording, the page went to Claude, and Claude's quote of it was thrown out too
 * before the page was checked, so the job was held instead of expiring.
 */

const POSTING = "https://careers.example.com/acme/1234-software-engineer";
const NOTICE = "You can’t view this job";

const state = vi.hoisted(() => ({ clicks: 0 }));

vi.mock("puppeteer-core/lib/puppeteer/puppeteer-core-browser.js", async () => {
  const { readNavPage: read, findQuotesOnPage: find } = await import("../src/autopilot/nav-page");
  return {
    connect: async () => ({
      pages: async () => [
        {
          mainFrame: () => ({
            childFrames: () => [],
            evaluate: async (fn: unknown, ...args: unknown[]) =>
              fn === read ? read() : fn === find ? find(args[0] as string[]) : { text: "", href: "" },
            click: async () => void state.clicks++,
          }),
          url: () => POSTING,
          screenshot: async () => "SHOT",
          emulateFocusedPage: async () => undefined,
          on: () => undefined,
        },
      ],
      disconnect: async () => undefined,
    }),
    ExtensionTransport: { connectTab: async () => ({}) },
  };
});
vi.mock("../src/fill/controller", () => ({ waitForTabSettled: async () => undefined }));
vi.mock("../src/unattended/dialogs", () => ({ answerDialogs: () => undefined }));

const { findForm, PAGE_SAYS } = await import("../src/autopilot/navigator");

function notice(words: string): void {
  document.title = "Acme careers";
  document.body.innerHTML = `<main><h1>${words}</h1><p>It may have been removed.</p><a href="https://careers.example.com/acme/jobs">See other jobs</a></main>`;
}

function shadowNotice(words: string): void {
  document.title = "Acme - Software Engineer";
  document.body.innerHTML = `<main><x-empty-state></x-empty-state><a href="https://careers.example.com/acme/jobs">See other jobs</a></main>`;
  const root = document.querySelector("x-empty-state")!.attachShadow({ mode: "open" });
  root.innerHTML = `<div><h2>${words}</h2></div>`;
}

const run = async (why: string) => {
  const navigate = vi.fn(async () => ({ action: "closed", ref: "", why, cost: 0, spent: 0 }));
  const events: { what: string; data?: unknown }[] = [];
  const outcome = await findForm(1, {
    client: { recipes: async () => [], recordRecipe: async () => ({}), navigate },
    jobId: "job-1",
    link: POSTING,
    trace: {
      event: (_kind: string, what: string, opts?: { data?: unknown }) => void events.push({ what, data: opts?.data }),
      snapshot: vi.fn(async () => undefined),
    },
    stopped: () => false,
  } as unknown as Parameters<typeof findForm>[1]);
  return { outcome, navigate, events };
};

beforeEach(() => {
  state.clicks = 0;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const size = this.closest("[hidden]") ? 0 : 20;
    return { width: size, height: size } as DOMRect;
  });
  vi.stubGlobal("chrome", {
    tabs: {
      get: async () => ({ id: 1, url: POSTING, title: "" }),
      query: async () => [{ id: 1 }],
      update: async () => ({}),
    },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("closed wording with a typographic apostrophe", () => {
  it("the reader reads it as closed, as it does the straight one", () => {
    notice(NOTICE);
    expect(readNavPage().closed).toBe("can't view this job");
    notice("You can't view this job");
    expect(readNavPage().closed).toBe("can't view this job");
    notice("The page you are looking for doesn’t exist");
    expect(readNavPage().closed).toBe("page you are looking for doesn't exist");
    notice("Position couldn’t be found");
    expect(readNavPage().closed).toBe("Position couldn't be found");
  });

  it("an open posting with typographic apostrophes still reads as open", () => {
    document.title = "Acme - Software Engineer";
    document.body.innerHTML = `<main><h1>Software Engineer</h1><p>We’re hiring. You’ll build what can’t wait.</p><button>Apply now</button></main>`;
    const info = readNavPage();
    expect(info.closed).toBeNull();
    expect(info.apply.map((a) => a.text)).toEqual(["Apply now"]);
  });

  it("expires in the page's own words without asking Claude", async () => {
    notice(NOTICE);
    const { outcome, navigate } = await run("unused");
    expect(navigate).not.toHaveBeenCalled();
    expect(state.clicks).toBe(0);
    expect(outcome).toMatchObject({ kind: "closed", reason: `${PAGE_SAYS} "can't view this job"` });
  });

  it("Claude's quote of it, inside a shadow root, is checked on the page and expires", async () => {
    shadowNotice(NOTICE);
    expect(readNavPage().closed).toBeNull();
    expect(findQuotesOnPage([NOTICE])).toEqual([{ quote: NOTICE, shadow: true, at: -1 }]);
    const { outcome, navigate, events } = await run(`The page says "${NOTICE}", so the posting is closed.`);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ kind: "closed", reason: `${PAGE_SAYS} "${NOTICE}"` });
    expect(events.some((e) => /shadow root/.test(e.what))).toBe(true);
  });

  it("held as before when the page doesn't show Claude's quote", async () => {
    shadowNotice("Something went wrong");
    const why = `The page says "${NOTICE}", so the posting is closed.`;
    const { outcome, events } = await run(why);
    expect(outcome).toMatchObject({ kind: "closed", reason: `Claude: ${why}` });
    expect(events.some((e) => /which no frame's text shows/.test(e.what))).toBe(true);
  });
});
