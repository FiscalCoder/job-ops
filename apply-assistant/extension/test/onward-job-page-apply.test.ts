// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunController } from "../src/fill/controller";
import { readOnward } from "../src/unattended/page-parts";

/**
 * A run started on a job page whose only fields were a region picker: its bare "Apply Now" was read
 * as the page's Submit, saved as "sending", clicked, and the application ended "unconfirmed" as if
 * sent. Such an Apply, with nothing on the page filled, is now marked as the job page's and clicked
 * on as a Next; a filled form's own "Apply" stays its Submit.
 */

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const size = this.closest("[hidden]") ? 0 : 200;
    return { width: size, height: size } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

const read = (html: string) => {
  document.body.innerHTML = html;
  return readOnward();
};
const marked = () => document.querySelector("[data-ac-send]")?.textContent ?? null;
const REGION = `<select name="select-region"><option>Select your region</option><option selected>English (US)</option></select>`;

describe("readOnward: a job page's bare Apply with nothing filled", () => {
  it("is marked as the job page's", () => {
    expect(
      read(`<header>${REGION}</header><main><h1>Senior Engineer</h1><p>About the role.</p><button>Apply Now</button></main><footer>${REGION}</footer>`),
    ).toMatchObject({ text: "Apply Now", disabled: false, jobPage: true });
    expect(marked()).toBe("Apply Now");
    expect(read(`<main><a role="button" href="#apply">Apply</a></main>`)).toMatchObject({ text: "Apply", jobPage: true });
    expect(read(`<main><form><input name="q"><button>Apply</button></form></main>`)).toMatchObject({ jobPage: true });
    expect(read(`<main><button>Jetzt bewerben</button></main>`)).toMatchObject({ jobPage: true });
  });

  it("a form with something filled, a Submit or a Next isn't", () => {
    const filled = read(`<form><input name="first" value="Ada"><input type="email" value="ada@example.com"><button>Apply</button></form>`);
    expect(filled).toMatchObject({ kind: "submit", text: "Apply" });
    expect(filled?.jobPage).toBeUndefined();
    expect(read(`<form><input type="checkbox" checked><button>Apply now</button></form>`)?.jobPage).toBeUndefined();
    expect(read(`<main><button>Submit application</button></main>`)?.jobPage).toBeUndefined();
    expect(read(`<form><input name="first"><button>Next</button><button>Apply</button></form>`)).toMatchObject({ kind: "next", text: "Next" });
  });
});

function sending(button: object) {
  const events: [string, string][] = [];
  const attempts: string[] = [];
  const clicks: string[] = [];
  const onward: string[] = [];
  const frame = {
    evaluate: async (fn: unknown) => (fn === readOnward ? button : false),
    click: async (selector: string) => {
      clicks.push(selector);
    },
    childFrames: () => [],
  };
  const page = { url: () => "https://jobs.example.com/roles/1", evaluate: async () => false, mainFrame: () => frame };
  const help = { attempt: async (_run: unknown, status: string) => (attempts.push(status), true), looking: false };
  const run = Object.assign(Object.create(RunController.prototype), {
    onward: null, tabClosed: false, sent: false, holding: false, closed: false, pagesSent: 0,
    problems: [], answeredProblems: [], started: new Set(), settledSteps: new Map(),
    state: { steps: [{}], cursor: 0 }, runId: "run-1", pageStep: "Senior Engineer", page, unattended: help,
    driver: { submitted: async () => false, problems: async () => [], where: () => ({ page, frame }) },
    trace: { event: (kind: string, message: string) => events.push([kind, message]) },
    dispatch: () => undefined,
    afterOnward: async (_help: unknown, kind: string) => {
      onward.push(kind);
    },
  });
  return { go: () => run.sendOn(help), run, events, attempts, clicks, onward };
}

describe("sendOn with the job page's Apply", () => {
  it("clicks it as a Next: nothing saved as sending, the application not sent", async () => {
    const s = sending({ kind: "submit", text: "Apply Now", disabled: false, jobPage: true });
    await s.go();
    expect(s.clicks).toEqual(["[data-ac-send]"]);
    expect(s.attempts).toEqual([]);
    expect(s.run.sent).toBe(false);
    expect(s.onward).toEqual(["next"]);
    expect(s.events.some(([kind, message]) => kind === "decision" && message.includes("clicked as Next"))).toBe(true);
  });

  it("a Submit not so marked is sent as before", async () => {
    const s = sending({ kind: "submit", text: "Apply Now", disabled: false });
    await s.go();
    expect(s.attempts).toEqual(["sending"]);
    expect(s.run.sent).toBe(true);
    expect(s.onward).toEqual(["submit"]);
  });

  it("a look run doesn't stop at it as at the final Submit", async () => {
    const s = sending({ kind: "submit", text: "Apply", disabled: false, jobPage: true });
    await s.run.sendOn({ ...s.run.unattended, looking: true });
    expect(s.onward).toEqual(["next"]);
  });
});
