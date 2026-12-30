// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { WorkdayDriver } from "../src/fill/workday-driver";

/**
 * A Workday Field of Study whose list words the answer differently took 40s: every search that
 * had one match (the remembered pick, "Other", Claude's pick) was picked by Workday on Enter with
 * no list shown, and each waited the whole list wait (5s) for a list that never opened. A pick
 * made "as before" was also searched for twice, waiting twice. Now a search stops waiting once
 * the field took a pick by itself, and a remembered pick already in the field isn't searched again.
 */

if (!globalThis.CSS?.escape)
  vi.stubGlobal("CSS", { escape: (s: string) => s.replace(/["\\]/g, "\\$&") });

const REF = "education-7--fieldOfStudy";
const ITEMS = [
  "Accounting",
  "Business Administration",
  "Computer and Information Science",
  "Economics",
  "Management Information Systems",
  "Other",
];

/** One-answer Workday search: none shows "No Items.", several a list, its only match is picked with no list. */
function showField(searches: string[]) {
  document.body.innerHTML = `<div data-automation-id="applyFlowPage">
    <div data-automation-id="formField-fieldOfStudy" data-fkit-id="${REF}"><label for="${REF}">Field of Study</label>
    <div data-automation-id="multiSelectContainer" id="ms7"><ul role="listbox" data-automation-id="selectedItemList"></ul>
    <div data-automation-id="multiselectInputContainer"><input id="${REF}" data-uxi-multiselect-id="ms7"></div></div></div></div>`;
  const input = document.getElementById(REF) as HTMLInputElement;
  const close = () => {
    for (const list of document.querySelectorAll("[data-popup]")) list.remove();
  };
  const pick = (label: string) => {
    const kept = document.querySelector("[data-automation-id='selectedItemList']");
    if (!kept) return;
    kept.innerHTML = `<li><div role="option" data-automation-id="selectedItem"><p>${label}</p></div></li>`;
    input.value = "";
  };
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
    if (event.key !== "Enter" || event.target !== input) return;
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = ITEMS.filter((i) => words.every((w) => i.toLowerCase().includes(w)));
    searches.push(input.value);
    setTimeout(() => {
      if (found.length === 1) return pick(found[0] ?? "");
      close();
      const list = document.createElement("ul");
      list.setAttribute("role", "listbox");
      list.setAttribute("data-popup", "");
      for (const label of found.length ? found : ["No Items."]) {
        const li = document.createElement("li");
        li.setAttribute("role", "option");
        li.textContent = label;
        li.addEventListener("click", () => {
          close();
          if (label !== "No Items.") pick(label);
        });
        list.append(li);
      }
      document.body.append(list);
    }, 50);
  });
}

type Fn = (...args: unknown[]) => unknown;
const handle = (el: Element) => ({
  evaluate: async (fn: Fn, ...args: unknown[]) => fn(el, ...args),
  click: async () => (el as HTMLElement).click(),
  focus: async () => (el as HTMLElement).focus(),
  $: async (selector: string) => {
    const found = el.querySelector(selector);
    return found ? handle(found) : null;
  },
});

function driverOnPage() {
  const press = async (key: string) => {
    const box = document.activeElement as HTMLInputElement | null;
    if (key === "Backspace" && box && "value" in box) {
      const from = box.selectionStart ?? box.value.length;
      const to = box.selectionEnd ?? from;
      box.value = from === to ? box.value.slice(0, -1) : box.value.slice(0, from) + box.value.slice(to);
      return;
    }
    (box ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  };
  const frame = {
    $: async (selector: string) => {
      const el = document.querySelector(selector);
      return el ? handle(el) : null;
    },
    $$: async (selector: string) => [...document.querySelectorAll(selector)].map(handle),
    $eval: async (selector: string, fn: Fn, ...args: unknown[]) => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`no ${selector}`);
      return fn(el, ...args);
    },
    $$eval: async (selector: string, fn: Fn, ...args: unknown[]) =>
      fn([...document.querySelectorAll(selector)], ...args),
    evaluate: async (fn: Fn, ...args: unknown[]) => fn(...args),
  };
  const page = {
    keyboard: {
      press,
      sendCharacter: async (text: string) => {
        const box = document.activeElement as HTMLInputElement;
        box.value += text;
      },
    },
  };
  const driver = Object.create(WorkdayDriver.prototype) as WorkdayDriver;
  Object.assign(driver as unknown as Record<string, unknown>, { page, frame, own: "" });
  return driver;
}

const entry = { ref: REF, label: "Field of Study", type: "select" } as never;
const WANTED = "Artificial Intelligence and Machine Learning";

describe("a Workday search whose only match Workday picks by itself", () => {
  // jsdom lays nothing out: every element counts as shown.
  let shown: PropertyDescriptor | undefined;
  beforeAll(() => {
    shown = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
    Object.defineProperty(HTMLElement.prototype, "offsetParent", {
      configurable: true,
      get() {
        return (this as HTMLElement).parentElement;
      },
    });
  });
  afterAll(() => {
    if (shown) Object.defineProperty(HTMLElement.prototype, "offsetParent", shown);
  });

  it("is picked as before without waiting for a list, and isn't searched for twice", async () => {
    const searches: string[] = [];
    showField(searches);
    const driver = driverOnPage();
    driver.rememberedPick = async () => "Computer and Information Science";
    driver.chooser = async () => {
      throw new Error("no Claude call");
    };
    const started = Date.now();
    const outcome = await driver.fill(entry, WANTED);
    expect(outcome).toMatchObject({ ok: true });
    expect(outcome.ok && outcome.result).toContain('"Computer and Information Science" as before');
    expect(searches.filter((s) => s === "Computer and Information Science")).toHaveLength(1);
    // Was over 10s: two searches, each waiting 5s for a list.
    expect(Date.now() - started).toBeLessThan(3_000);
  }, 30_000);

  it("Claude's pick among everything found is made without a list wait per one-match search", async () => {
    const searches: string[] = [];
    showField(searches);
    const driver = driverOnPage();
    driver.rememberedPick = async () => null;
    driver.searchTerms = async () => ["Machine Learning", "Information Science"];
    driver.chooser = async (_label, _wanted, choices) => {
      expect(choices).toContain("Computer and Information Science");
      return "Computer and Information Science";
    };
    const started = Date.now();
    const outcome = await driver.fill(entry, WANTED);
    expect(outcome).toMatchObject({ ok: true });
    expect(document.querySelector("[data-automation-id='selectedItem']")?.textContent).toBe(
      "Computer and Information Science",
    );
    expect(searches).toContain("Other");
    // Was over 15s: "Information Science", "Other" and Claude's pick each waited 5s.
    expect(Date.now() - started).toBeLessThan(6_000);
  }, 40_000);
});
