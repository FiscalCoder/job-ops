import type {
  Frame,
  Page,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";

/**
 * The page the Lever and Ashby fillers work on, answered from inside the page itself: a phone's
 * browser has no chrome.debugger. Only the commands those two fillers use, so the same fillers run
 * here unchanged. It types and clicks as any autofill does, and never presses Submit.
 */

const setValue = (el: HTMLElement, value: string): void => {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  // React only hears of a value set past its own setter.
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
};

const textBox = (): HTMLInputElement | HTMLTextAreaElement | null => {
  const el = document.activeElement;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null;
};

class Handle {
  constructor(private readonly node: unknown) {}
  asElement(): Handle | null {
    return this.node instanceof Element ? this : null;
  }
  async evaluate(fn: (el: unknown, ...args: unknown[]) => unknown, ...args: unknown[]): Promise<unknown> {
    return fn(this.node, ...args);
  }
  async evaluateHandle(fn: (el: unknown) => unknown): Promise<Handle> {
    return new Handle(fn(this.node));
  }
  async click(): Promise<void> {
    const el = this.node as HTMLElement;
    el.scrollIntoView({ block: "center" });
    for (const kind of ["mousedown", "mouseup"])
      el.dispatchEvent(new MouseEvent(kind, { bubbles: true, cancelable: true }));
    el.focus();
    el.click();
  }
  async select(value: string): Promise<void> {
    setValue(this.node as HTMLElement, value);
    (this.node as HTMLElement).dispatchEvent(new Event("change", { bubbles: true }));
  }
}

const all = (selector: string): Element[] => [...document.querySelectorAll(selector)];

const frame = {
  detached: false,
  $: async (selector: string) => {
    const el = document.querySelector(selector);
    return el ? new Handle(el) : null;
  },
  $$: async (selector: string) => all(selector).map((el) => new Handle(el)),
  $eval: async (selector: string, fn: (el: Element) => unknown) => {
    const el = document.querySelector(selector);
    if (!el) throw new Error(`Nothing on the page matches ${selector}`);
    return fn(el);
  },
  $$eval: async (selector: string, fn: (els: Element[]) => unknown) => fn(all(selector)),
  evaluate: async (fn: (...args: unknown[]) => unknown, ...args: unknown[]) => fn(...args),
  click: async (selector: string) => {
    const el = document.querySelector(selector);
    if (el) await new Handle(el).click();
  },
};

const keyboard = {
  down: async () => {},
  up: async () => {},
  /** The fillers only press Ctrl+A, Backspace and Escape. */
  press: async (key: string) => {
    const box = textBox();
    if (key === "a") box?.select();
    else if (key === "Backspace" && box?.value) {
      if (!document.execCommand("delete") || box.value) setValue(box, "");
    } else if (key === "Escape")
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  },
  sendCharacter: async (text: string) => {
    const box = textBox();
    if (box && (!document.execCommand("insertText", false, text) || box.value === "")) setValue(box, text);
  },
};

export const phoneFrame = frame as unknown as Frame;
export const phonePage = { frames: () => [frame], mainFrame: () => frame, keyboard } as unknown as Page;
