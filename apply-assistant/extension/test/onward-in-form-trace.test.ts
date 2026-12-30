// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunController } from "../src/fill/controller";
import { readOnward } from "../src/unattended/page-parts";

/**
 * "No confirmation after Submit" on pages whose button read as the Submit ("Apply") while the
 * fields filled sat in another form, or in none: the send event told only the button's words,
 * so a click that sent the filled form couldn't be told from one that sent nothing. The button
 * read now says whether it belongs to a form with fields (inside it, or tied to it by `form=`)
 * and how many filled fields are outside that form; the send event carries both.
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

describe("readOnward: is the button in the form", () => {
  it("a form's own Submit, with every filled field in it", () => {
    expect(
      read(`<form><input name="name" value="Ada Example"><input type="email" value="ada@example.com"><button>Submit application</button></form>`),
    ).toMatchObject({ kind: "submit", inForm: true, filledOutside: 0 });
  });

  it("an Apply outside the form whose fields were filled", () => {
    expect(
      read(`<form><input name="name" value="Ada Example"></form><section><button>Apply</button></section>`),
    ).toMatchObject({ kind: "submit", text: "Apply", inForm: false, filledOutside: 1 });
  });

  it("an Apply in a form of its own, the filled fields in another", () => {
    expect(
      read(`<form><input name="name" value="Ada Example"><input type="checkbox" checked></form><form><input name="q"><button>Apply</button></form>`),
    ).toMatchObject({ kind: "submit", inForm: true, filledOutside: 2 });
  });

  it("a button tied to the form by its form attribute counts as in it", () => {
    expect(
      read(`<form id="f"><input name="name" value="Ada Example"></form><button form="f">Submit application</button>`),
    ).toMatchObject({ kind: "submit", inForm: true, filledOutside: 0 });
  });
});

describe("sendOn: the send event", () => {
  it("tells whether the clicked button was in the form", async () => {
    document.body.innerHTML = `<form><input name="name" value="Ada Example"></form><section><button>Apply</button></section>`;
    const events: [string, string, unknown][] = [];
    const frame = {
      evaluate: async (fn: unknown) => (fn === readOnward ? readOnward() : false),
      click: async () => undefined,
      childFrames: () => [],
    };
    const page = { url: () => "https://jobs.example.com/roles/1", evaluate: async () => false, mainFrame: () => frame };
    const help = { attempt: async () => true, looking: false };
    const run = Object.assign(Object.create(RunController.prototype), {
      onward: null, tabClosed: false, sent: false, holding: false, closed: false, pagesSent: 0,
      problems: [], answeredProblems: [], started: new Set(), settledSteps: new Map(),
      state: { steps: [{}], cursor: 0 }, runId: "run-1", pageStep: "Engineer", page, unattended: help,
      driver: { submitted: async () => false, problems: async () => [], where: () => ({ page, frame }) },
      trace: { event: (kind: string, message: string, extra?: { data?: unknown }) => events.push([kind, message, extra?.data]) },
      dispatch: () => undefined,
      afterOnward: async () => undefined,
    });
    await run.sendOn(help);
    const send = events.find(([kind]) => kind === "send");
    expect(send?.[2]).toMatchObject({ text: "Apply", kind: "submit", inForm: false, filledOutside: 1 });
  });
});
