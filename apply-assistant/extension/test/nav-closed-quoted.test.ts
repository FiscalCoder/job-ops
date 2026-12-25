// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://careers.example.com/acme/1234-software-engineer"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { findQuotesOnPage, readNavPage } from "../src/autopilot/nav-page";

/**
 * A hosted careers platform shows a removed posting's notice ("Sorry, this job has expired")
 * inside a web component's open shadow root, which body.innerText leaves out; another page puts
 * it below a long menu, past the top the reader looks at. Plain code read no closed wording,
 * Claude saw it in the screenshot and said closed, and a Claude "closed" was only held. When the
 * page itself shows Claude's quote and it is known closed wording, the job expires in the page's
 * own words; anything else is held as before.
 */

const POSTING = "https://careers.example.com/acme/1234-software-engineer";
const NOTICE = "Sorry, this job has expired";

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

/** The notice drawn by a web component in its own shadow root, then a link to other jobs. */
function shadowNotice(words = NOTICE): void {
  document.title = "Acme - Software Engineer";
  document.body.innerHTML = `<header><a href="https://careers.example.com/acme">Acme careers</a></header>
    <main><x-empty-state></x-empty-state><a href="https://careers.example.com/acme/jobs">See other jobs</a></main>`;
  const root = document.querySelector("x-empty-state")!.attachShadow({ mode: "open" });
  root.innerHTML = `<style>h2{color:red}</style><div><h2>${words}</h2><p>Have a look at our other openings.</p></div>`;
}

/** The notice in the page itself, below a menu longer than the top the reader looks at. */
function deepNotice(): void {
  document.title = "Acme careers";
  const menu = Array.from({ length: 60 }, (_, i) => `<a href="https://careers.example.com/acme/j/${i}">Open role number ${i} in engineering</a>`);
  document.body.innerHTML = `<header><nav>${menu.join(" ")}</nav></header><main><div class="notice">${NOTICE}</div></main>`;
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

describe("a closed notice plain code can't read, quoted by Claude", () => {
  it("the reader misses a notice inside a shadow root or below the top", () => {
    shadowNotice();
    expect(readNavPage().closed).toBeNull();
    deepNotice();
    expect(readNavPage().closed).toBeNull();
  });

  it("finds a quote inside an open shadow root, and in the page's whole text", () => {
    shadowNotice();
    expect(findQuotesOnPage([NOTICE, "Not on the page"])).toEqual([{ quote: NOTICE, shadow: true, at: -1 }]);
    deepNotice();
    const [found] = findQuotesOnPage(["sorry, this job  has expired"]);
    expect(found?.shadow).toBe(false);
    expect(found?.at).toBeGreaterThan(1_200);
  });

  it("expires in the page's own words when the notice is in a shadow root", async () => {
    shadowNotice();
    const { outcome, navigate, events } = await run(`The page says "${NOTICE}", so the posting is closed.`);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(state.clicks).toBe(0);
    expect(outcome).toMatchObject({ kind: "closed", reason: `${PAGE_SAYS} "${NOTICE}"` });
    expect(events.some((e) => /shadow root/.test(e.what))).toBe(true);
  });

  it("expires in the page's own words when the notice is below the top", async () => {
    deepNotice();
    const { outcome } = await run(`Page says “${NOTICE}.”; the posting is no longer accepting applications.`);
    expect(outcome).toMatchObject({ kind: "closed", reason: `${PAGE_SAYS} "${NOTICE}"` });
  });

  it("held as before when the page doesn't show the quote", async () => {
    shadowNotice("Something went wrong");
    const why = `The page says "${NOTICE}", so the posting is closed.`;
    const { outcome, events } = await run(why);
    expect(outcome).toMatchObject({ kind: "closed", reason: `Claude: ${why}` });
    expect(events.some((e) => /which no frame's text shows/.test(e.what))).toBe(true);
  });

  it("held as before when the quote isn't closed wording, or nothing is quoted", async () => {
    shadowNotice();
    for (const why of ['Only "See other jobs" is on the page, so the posting is gone.', "The posting looks closed."]) {
      const { outcome } = await run(why);
      expect(outcome).toMatchObject({ kind: "closed", reason: `Claude: ${why}` });
    }
  });
});
