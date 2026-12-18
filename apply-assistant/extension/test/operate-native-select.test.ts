// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type OperateApi, operateField } from "../src/fill/operate";
import type { OperateRequest, OperateTurn } from "../src/lib/api";

/**
 * Claude's element tool typing into a native dropdown (a State or a month select). Chrome's
 * text insertion (what sendCharacter sends) only goes into something editable: with a select
 * focused, the text lands in the last text box that had the caret, another field, and the
 * dropdown stays as it was. The fake keyboard here does what Chrome did in the lab.
 */

const FORM = `<form>
  <div class="row"><label for="addr">Address</label><input id="addr" value="1 Example Road"></div>
  <div class="row"><label for="state">State</label>
    <select id="state"><option value="" selected>Please Select</option><option value="10">Goa</option>
    <option value="11">Karnataka</option><option value="12">Kerala</option></select></div>
</form>`;

const run = <T>(fn: unknown, args: unknown[]) => (fn as (...a: unknown[]) => T)(...args);

function fakePage() {
  let caret: HTMLInputElement | HTMLTextAreaElement | null = null;
  document.addEventListener("focusin", (e) => {
    const t = e.target as Element;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) caret = t;
  });
  const editable = (el: Element | null) =>
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null;
  const handle = (el: Element) => ({
    click: async () => (el as HTMLElement).focus(),
    evaluate: async (fn: unknown, ...args: unknown[]) => run(fn, [el, ...args]),
    select: async (value: string) => {
      (el as HTMLSelectElement).value = value;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return [value];
    },
  });
  const frame = {
    detached: false,
    evaluate: async (fn: unknown, ...args: unknown[]) => run(fn, args),
    $: async (selector: string) => {
      const el = document.querySelector(selector);
      return el ? handle(el) : null;
    },
    frameElement: async () => null,
  };
  const page = {
    url: () => "https://jobs.example.com/apply",
    evaluate: async (fn: unknown, ...args: unknown[]) => run(fn, args),
    screenshot: async () => "AAAA",
    frames: () => [frame],
    mainFrame: () => frame,
    mouse: { click: async () => {}, move: async () => {}, wheel: async () => {} },
    keyboard: {
      press: async (key: string) => {
        const el = editable(document.activeElement);
        if (key === "Backspace" && el && el.selectionStart === 0 && el.selectionEnd === el.value.length)
          el.value = "";
      },
      sendCharacter: async (text: string) => {
        const el = editable(document.activeElement) ?? caret;
        if (el) el.value += text;
      },
      down: async () => {},
      up: async () => {},
    },
  };
  return { page, frame };
}

/** Claude's turns: the element tool's type on the dropdown, then finish. */
function scripted(text: string) {
  const results: unknown[] = [];
  let outline = "";
  const api: OperateApi = {
    async turn(body: OperateRequest): Promise<OperateTurn> {
      if ("outline" in body) {
        outline = body.outline;
        const ref = /^(e\d+) select/m.exec(outline)?.[1];
        return {
          session: "00000000-0000-4000-8000-000000000000",
          calls: [{ id: "c1", name: "element", toolset: null, input: { ref, action: "type", text } }],
          done: false,
          why: "",
          value: null,
          cost: 0,
        };
      }
      if ("results" in body) results.push(...body.results);
      return { session: body.session, calls: [], done: true, why: "", value: text, cost: 0 };
    },
    stop: async () => {},
  };
  return { api, results, outline: () => outline };
}

describe("Claude types into a native dropdown", () => {
  beforeEach(() => {
    document.body.innerHTML = FORM;
    // jsdom has no CSS.escape (the checks build selectors with it).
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

  const operate = (api: OperateApi, page: unknown, frame: unknown) =>
    operateField(
      {
        page,
        frame,
        selector: "#state",
        readBack: async () => document.querySelector<HTMLSelectElement>("#state")?.selectedOptions[0]?.text ?? "",
      } as never,
      { label: "State" } as never,
      "Karnataka",
      "",
      api,
      { help: null, stopped: () => false },
    );

  it("chooses the matching option, and the field typed in before stays as it was", async () => {
    const { page, frame } = fakePage();
    // The address was the last text box filled: the caret was there.
    document.querySelector<HTMLInputElement>("#addr")?.focus();
    const claude = scripted("Karnataka");
    const outcome = await operate(claude.api, page, frame);
    expect(claude.outline()).toMatch(/^e\d+ select "State"/m);
    expect(document.querySelector<HTMLSelectElement>("#state")?.value).toBe("11");
    expect(document.querySelector<HTMLInputElement>("#addr")?.value).toBe("1 Example Road");
    expect(claude.results).toEqual([expect.objectContaining({ ok: true, text: 'Chose "Karnataka"' })]);
    expect(outcome.ok).toBe(true);
  });

  it("with no option like the text: refused with the dropdown's choices, nothing typed anywhere", async () => {
    const { page, frame } = fakePage();
    document.querySelector<HTMLInputElement>("#addr")?.focus();
    const claude = scripted("Atlantis");
    const outcome = await operate(claude.api, page, frame);
    expect(document.querySelector<HTMLSelectElement>("#state")?.value).toBe("");
    expect(document.querySelector<HTMLInputElement>("#addr")?.value).toBe("1 Example Road");
    expect(claude.results).toEqual([
      expect.objectContaining({ ok: false, text: expect.stringContaining("Goa | Karnataka | Kerala") }),
    ]);
    expect(outcome.ok).toBe(false);
  });
});
