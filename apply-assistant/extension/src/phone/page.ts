import type {
  Frame,
  Page,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";

/**
 * The page the Lever, Ashby and general fillers work on, answered from inside the page itself: a phone's
 * browser has no chrome.debugger. Only the commands those fillers use, so the same fillers run here
 * unchanged. It types and clicks as any autofill does, and never presses Submit.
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
  el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
};

/** The element with the focus, also inside web components. */
const focused = (): Element | null => {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
};

const textBox = (): HTMLInputElement | HTMLTextAreaElement | null => {
  const el = focused();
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
  async focus(): Promise<void> {
    (this.node as HTMLElement).focus();
  }
  async scrollIntoView(): Promise<void> {
    (this.node as HTMLElement).scrollIntoView({ block: "center" });
  }
  async $(selector: string): Promise<Handle | null> {
    const el = (this.node as Element).querySelector(selector);
    return el ? new Handle(el) : null;
  }
  async $$(selector: string): Promise<Handle[]> {
    return [...(this.node as Element).querySelectorAll(selector)].map((el) => new Handle(el));
  }
  async select(value: string): Promise<void> {
    setValue(this.node as HTMLElement, value);
    (this.node as HTMLElement).dispatchEvent(new Event("change", { bubbles: true }));
  }
}

/** "pierce/…" also finds what's inside web components. */
const all = (selector: string, root: Document | ShadowRoot = document): Element[] => {
  if (!selector.startsWith("pierce/")) return [...root.querySelectorAll(selector)];
  const inside = [...root.querySelectorAll("*")].flatMap((el) => (el.shadowRoot ? all(selector, el.shadowRoot) : []));
  return [...root.querySelectorAll(selector.slice("pierce/".length)), ...inside];
};
const first = (selector: string): Element | null => all(selector)[0] ?? null;

const frame = {
  detached: false,
  $: async (selector: string) => {
    const el = first(selector);
    return el ? new Handle(el) : null;
  },
  $$: async (selector: string) => all(selector).map((el) => new Handle(el)),
  $eval: async (selector: string, fn: (el: Element, ...args: unknown[]) => unknown, ...args: unknown[]) => {
    const el = first(selector);
    if (!el) throw new Error(`Nothing on the page matches ${selector}`);
    return fn(el, ...args);
  },
  $$eval: async (selector: string, fn: (els: Element[], ...args: unknown[]) => unknown, ...args: unknown[]) => fn(all(selector), ...args),
  evaluate: async (fn: (...args: unknown[]) => unknown, ...args: unknown[]) => fn(...args),
  click: async (selector: string) => {
    const el = first(selector);
    if (el) await new Handle(el).click();
  },
};

const keyboard: Record<"down" | "up" | "press" | "sendCharacter" | "type", (text: string) => Promise<void>> = {
  down: async () => {},
  up: async () => {},
  /** Ctrl+A and Backspace work on the box; other keys are only told to the page, so Enter never sends a form. */
  press: async (key: string) => {
    const box = textBox();
    if (key === "a") box?.select();
    else if (key === "Backspace" && box?.value) {
      if (!document.execCommand("delete") || box.value) setValue(box, "");
    } else
      for (const kind of ["keydown", "keyup"])
        focused()?.dispatchEvent(new KeyboardEvent(kind, { key, code: key, bubbles: true, composed: true, cancelable: true }));
  },
  type: async (text: string) => keyboard.sendCharacter(text),
  sendCharacter: async (text: string) => {
    const box = textBox();
    if (box && (!document.execCommand("insertText", false, text) || box.value === "")) setValue(box, text);
  },
};

export const phoneFrame = frame as unknown as Frame;
export const phonePage = { frames: () => [frame], mainFrame: () => frame, url: () => location.href, on: () => {}, off: () => {}, keyboard } as unknown as Page;
