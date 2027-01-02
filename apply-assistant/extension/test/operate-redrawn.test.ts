// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RunController } from "../src/fill/controller";
import { GenericDriver } from "../src/fill/generic-driver";
import { type OperateApi, operateField } from "../src/fill/operate";
import type { OperateRequest, OperateTurn } from "../src/lib/api";

/**
 * A field the page drew again (new id) after an earlier one changed it: attaching the résumé
 * made the site fill the form from it, and its phone country list came back with a new id.
 * Claude's takeover had no field to outline, looked at the one with the focus and changed
 * nothing; the application was held (a live run, 2026-12-20). The field gone is now said, and
 * the page is read again and planned from there, as when a plain fill finds it gone.
 */

const FORM = `<form>
  <div class="row"><label for="company">Current company</label><input id="company" value="Example Ltd"></div>
  <div class="row"><span id="phone-label">Phone number</span>
    <input id="field-78" aria-label="Search" role="combobox" value="+44 GB">
    <input id="field-28" aria-labelledby="phone-label" value="7700 900000"></div>
</form>`;

const run = <T>(fn: unknown, args: unknown[]) => (fn as (...a: unknown[]) => T)(...args);

function fakePage() {
  const frame = {
    detached: false,
    evaluate: async (fn: unknown, ...args: unknown[]) => run(fn, args),
    $: async () => null,
    frameElement: async () => null,
  };
  const page = {
    url: () => "https://jobs.example.com/apply",
    evaluate: async (fn: unknown, ...args: unknown[]) => run(fn, args),
    screenshot: async () => "AAAA",
    frames: () => [frame],
    mainFrame: () => frame,
    mouse: { click: async () => {}, move: async () => {}, wheel: async () => {} },
    keyboard: { press: async () => {}, sendCharacter: async () => {}, down: async () => {}, up: async () => {} },
  };
  return { page, frame };
}

/** Claude finishes at once, leaving things as they are (what it did in the live run). */
function finishes() {
  const outlines: string[] = [];
  const api: OperateApi = {
    async turn(body: OperateRequest): Promise<OperateTurn> {
      if ("outline" in body) outlines.push(body.outline);
      return {
        session: "00000000-0000-4000-8000-000000000000",
        calls: [],
        done: true,
        why: "The highlighted field already shows a value, so I left it as is.",
        value: null,
        cost: 0,
      };
    },
    stop: async () => {},
  };
  return { api, outlines };
}

describe("Claude's takeover of a field the page drew again", () => {
  beforeEach(() => {
    document.body.innerHTML = FORM;
    vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/[^\w-]/g, "\\$&") });
    vi.stubGlobal("createImageBitmap", async () => ({ width: 1024 }));
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext() {
          return { drawImage() {} };
        }
        async convertToBlob() {
          return { arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer };
        }
      },
    );
    vi.stubGlobal("fetch", async () => ({ blob: async () => ({}) }));
    Element.prototype.getBoundingClientRect = () =>
      ({ x: 10, y: 10, width: 100, height: 20, top: 10, left: 10, right: 110, bottom: 30 }) as DOMRect;
    Element.prototype.checkVisibility = () => true;
  });

  const operate = (selector: string, api: OperateApi, wanted = "") => {
    const { page, frame } = fakePage();
    return operateField(
      {
        page,
        frame,
        selector,
        readBack: async () => document.querySelector<HTMLInputElement>(selector)?.value ?? "",
      } as never,
      { label: "x7Qp2LmZa" } as never,
      wanted,
      "",
      api,
      { help: null, stopped: () => false },
    );
  };

  it("says the field isn't on the page any more when its ref matches nothing", async () => {
    document.querySelector<HTMLInputElement>("#company")?.focus();
    const claude = finishes();
    const outcome = await operate("#field-31", claude.api);
    expect(claude.outlines).toEqual([""]);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toMatch(/^Claude couldn't set it: The highlighted field/);
    expect(outcome.reason).toMatch(/field not found on the page/i);
  });

  it("picks of a \"select all that apply\" count when all of them show, \";\" or \",\" between them", async () => {
    document.body.innerHTML = FORM.replace('value="Example Ltd"', 'value="Research or summarization, Data analysis or insights"');
    const says = (value: string): OperateApi => ({
      turn: async () => ({ session: "00000000-0000-4000-8000-000000000000", calls: [], done: true, why: "Two fit.", value, cost: 0 }),
      stop: async () => {},
    });
    expect(await operate("#company", says("Research or summarization; Data analysis or insights"))).toMatchObject({ ok: true, chose: ["Research or summarization", "Data analysis or insights"] });
    expect(await operate("#company", says("Research or summarization; Task automation"))).toMatchObject({ ok: false });
  });

  it("text Claude wrote itself counts when the field shows it, also when it doesn't say the value", async () => {
    // A cover letter with no saved one: typed, shown, and still "couldn't set it" (a live run, 2027-01-02).
    const letter = "Dear Hiring Team,\n\nI am excited to apply for this role.";
    const writes = (typed: string): OperateApi => {
      let turns = 0;
      return {
        turn: async () => ({
          session: "00000000-0000-4000-8000-000000000000",
          calls: turns++ ? [] : [{ id: "c1", name: "type", toolset: "computer" as const, input: { text: typed } }],
          done: turns > 1,
          why: "Typed a short cover letter.",
          value: null,
          cost: 0,
        }),
        stop: async () => {},
      } as OperateApi;
    };
    const page = (shown: string) => {
      document.body.innerHTML = `<form><textarea id="letter" aria-label="Cover Letter"></textarea></form>`;
      const box = document.querySelector<HTMLTextAreaElement>("#letter");
      if (box) box.value = shown;
      box?.focus();
    };
    page(letter);
    expect(await operate("#letter", writes(letter))).toMatchObject({ ok: true, chose: letter });
    page("");
    expect(await operate("#letter", writes(letter))).toMatchObject({ ok: false });
    page("Something that was there before");
    expect(await operate("#letter", writes(letter))).toMatchObject({ ok: false });
    // Your own answer was wanted: other text never counts for it.
    page(letter);
    expect(await operate("#letter", writes(letter), "My saved letter")).toMatchObject({ ok: false });
  });

  it("a field still there that Claude didn't set: the reason is as before", async () => {
    document.body.innerHTML = FORM.replace('value="+44 GB"', 'value=""');
    const claude = finishes();
    const outcome = await operate("#field-78", claude.api);
    expect(outcome).toEqual({
      ok: false,
      reason: "Claude couldn't set it: The highlighted field already shows a value, so I left it as is.",
    });
  });
});

describe("the run after a takeover found the field gone", () => {
  const gone =
    "Claude couldn't set it: nothing to work; Field not found on the page (it was drawn again)";

  function controller(reason: string, reread: Set<string>) {
    const nextPage = vi.fn();
    const escalate = vi.fn(() => true);
    const step = {
      seq: 15,
      operate: true,
      value: null,
      entry: { ref: "#field-31", label: "x7Qp2LmZa", type: "text", required: true },
    };
    const run = Object.assign(Object.create(RunController.prototype), {
      busy: false,
      tabClosed: false,
      closed: false,
      unattended: null,
      pageStep: "Application",
      rereadPlain: reread,
      state: { paused: false, steps: [step] },
      job: { jobId: "job-1" },
      trace: { event: vi.fn() },
      // The generic form's driver: one that pages (the page can be read again).
      driver: Object.assign(Object.create(GenericDriver.prototype), {
        operate: async () => ({ ok: false, reason }),
        problems: async () => [],
        readBack: async () => "",
      }),
      client: {},
      movedTo: async () => null,
      emit: () => {},
      clearCookieBanner: async () => {},
      onAllowedSite: async () => true,
      mark: async () => {},
      snapshot: async () => {},
      traceFailure: async () => {},
      leftBehind: () => false,
      apply: () => {},
      loop: () => {},
      nextPage,
      escalate,
    });
    return { run, step, nextPage, escalate };
  }

  it("reads the page again and plans it from that field, without Claude", async () => {
    const { run, step, nextPage, escalate } = controller(gone, new Set());
    await run.fill(step);
    expect(escalate).not.toHaveBeenCalled();
    expect(nextPage).toHaveBeenCalledWith(
      "Application",
      { kind: "from", from: { ref: "#field-31", label: "x7Qp2LmZa", nth: 0 } },
      false,
    );
  });

  it("once per page: read again already, Claude's turn as before", async () => {
    const { run, step, nextPage, escalate } = controller(gone, new Set(["Application"]));
    await run.fill(step);
    expect(nextPage).not.toHaveBeenCalled();
    expect(escalate).toHaveBeenCalledWith(step, gone);
  });

  it("a field still there that Claude couldn't set: Claude's turn as before", async () => {
    const { run, step, nextPage, escalate } = controller("Claude couldn't set it: no option fits", new Set());
    await run.fill(step);
    expect(nextPage).not.toHaveBeenCalled();
    expect(escalate).toHaveBeenCalledOnce();
  });
});
