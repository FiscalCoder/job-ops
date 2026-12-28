/**
 * What an Apply click that changed nothing leaves to tell why: clicked before the page's script
 * was ready (no framework on the button yet, nothing in the page moving after it), a dialog that
 * opened where the fingerprint doesn't look (past the text it keeps, or drawn invisible), or a
 * page that did nothing for anyone. Facts only, never the page's words. Self-contained: runs
 * inside the page (its main world), once before the click and once after.
 */

export interface ClickFacts {
  /** ms since the page's load event ended (null before it did). */
  readonly sinceLoadMs: number | null;
  readonly readyState: string;
  readonly visibility: string;
  readonly focused: boolean;
  /** The clicked element is still in the page (a redraw replaces it). */
  readonly connected: boolean;
  /** A framework (React, Vue, Angular, Svelte) has taken the element or a parent over. */
  readonly framework: boolean;
  /** Dialog-like parts (dialog, role=dialog, aria-modal): all of them, and those on show. */
  readonly dialogs: number;
  readonly dialogsShown: number;
  /** The page's whole text length (the fingerprint keeps only the first 3,000 characters). */
  readonly textLength: number;
  /** Changes in the page since the click (after only; null before). */
  readonly mutations: number | null;
  /**
   * What a click at the element's middle reaches: "itself", "off screen", "nothing", "not known",
   * or the element on top of it ("iframe (fixed)": a chat or banner drawn over the button).
   */
  readonly reaches?: string;
  /** Its aria-expanded (a menu toggle's open state); null when it has none. */
  readonly expanded?: string | null;
  /**
   * A menu toggle's menu (aria-haspopup, a "dropdown" data-toggle, aria-controls): its items, those
   * drawn, and those drawn with a web link; null when it isn't a toggle or has no menu found.
   */
  readonly menu?: { readonly items: number; readonly shown: number; readonly links: number } | null;
  /** Frames on show in the page (a chat or apply window drawn in a frame). */
  readonly framesShown?: number;
}

/** One line for the trace: when it was clicked, whether a script had the button, what moved. */
export function clickFactsLine(before: ClickFacts, after: ClickFacts): string {
  const since = before.sinceLoadMs === null ? "before the page finished loading" : `${(before.sinceLoadMs / 1000).toFixed(1)}s after the page loaded`;
  return [
    `clicked ${since}`,
    before.framework ? "a script had the button" : "no framework seen on the button",
    `${after.mutations ?? 0} changes in the page after it`,
    `${after.dialogsShown} of ${after.dialogs} dialogs on show (${before.dialogsShown} before)`,
    `text ${before.textLength} → ${after.textLength} characters`,
    after.connected ? "the button is still there" : "the button was replaced",
    `${after.visibility}${after.focused ? ", focused" : ""}`,
    // Covered (the click went to something on top), a menu toggle that didn't open, or a frame
    // that opened over the page: what tells them apart.
    `the click point reaches ${after.reaches ?? "not known"}${before.reaches && before.reaches !== after.reaches ? ` (${before.reaches} before)` : ""}`,
    ...(before.expanded != null || after.expanded != null ? [`aria-expanded ${before.expanded ?? "none"} → ${after.expanded ?? "none"}`] : []),
    ...(after.menu ? [`its menu: ${after.menu.shown} of ${after.menu.items} items on show, ${after.menu.links} with a link`] : []),
    `${after.framesShown ?? 0} frames on show (${before.framesShown ?? 0} before)`,
  ].join("; ");
}

export function clickFacts(mark: string, phase: "before" | "after"): ClickFacts {
  const KEY = Symbol.for("apply-assistant-nav-click");
  const store = window as unknown as Record<symbol, { el: Element | null; count: number; observer: MutationObserver } | undefined>;
  if (phase === "before") {
    store[KEY]?.observer.disconnect();
    const watch = { el: document.querySelector(`[data-ac-nav="${mark}"]`), count: 0, observer: null as unknown as MutationObserver };
    // Not the marks the navigator's own read puts on clickable parts.
    watch.observer = new MutationObserver((records) => {
      watch.count += records.filter((r) => r.attributeName !== "data-ac-nav").length;
    });
    watch.observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    store[KEY] = watch;
  }
  const watch = store[KEY];
  const el = watch?.el ?? null;
  let framework = false;
  for (let node: Element | null = el, up = 0; node && up < 4 && !framework; node = node.parentElement, up++)
    framework = Object.keys(node).some((k) => /^(__react|__vue|_vnode|__ng|__svelte|_reactListening)/.test(k));
  const opaque = (node: Element | null): boolean => {
    if (!node) return true;
    const style = getComputedStyle(node);
    return style.display !== "none" && !(style.opacity !== "" && Number(style.opacity) < 0.05) && opaque(node.parentElement);
  };
  const shownNow = (node: Element) => {
    const box = node.getBoundingClientRect();
    const inView = box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth;
    return box.width > 1 && box.height > 1 && inView && getComputedStyle(node).visibility !== "hidden" && opaque(node);
  };
  const dialogs = [...document.querySelectorAll("dialog, [role='dialog'], [role='alertdialog'], [aria-modal='true']")];
  const load = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  const mutations = phase === "after" && watch ? watch.count : null;
  if (phase === "after") watch?.observer.disconnect();
  // Drawn, in view or not (a menu may open below the window's edge).
  const drawn = (node: Element) => {
    const box = node.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && getComputedStyle(node).visibility !== "hidden" && opaque(node);
  };
  const reaches = ((): string => {
    if (!el?.isConnected) return "nothing";
    const box = el.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return "off screen";
    const root = el.getRootNode() as Document | ShadowRoot;
    const from = typeof root.elementFromPoint === "function" ? root : document;
    if (typeof from.elementFromPoint !== "function") return "not known";
    const hit = from.elementFromPoint(x, y);
    if (!hit) return "nothing";
    if (hit === el || el.contains(hit)) return "itself";
    let pinned = false;
    for (let node: Element | null = hit; node && !pinned; node = node.parentElement)
      pinned = /^(fixed|sticky)$/.test(getComputedStyle(node).position);
    return `${hit.tagName.toLowerCase()}${pinned ? " (fixed)" : ""}`;
  })();
  const popup = el?.getAttribute("aria-haspopup");
  const toggle =
    el !== null &&
    ((popup !== null && popup !== undefined && popup !== "false") ||
      /dropdown/i.test(`${el.getAttribute("data-toggle") ?? ""} ${el.getAttribute("data-bs-toggle") ?? ""}`) ||
      el.hasAttribute("aria-controls"));
  const controls = el?.getAttribute("aria-controls");
  const menuEl = !el || !toggle
    ? null
    : ((controls ? document.getElementById(controls) : null) ??
      el.parentElement?.querySelector("[role='menu'], [role='listbox'], .dropdown-menu") ??
      null);
  const items = menuEl ? [...menuEl.querySelectorAll("a, button, [role='menuitem'], [role='option']")] : [];
  const menu = menuEl
    ? {
        items: items.length,
        shown: items.filter(drawn).length,
        links: items.filter((i) => drawn(i) && /^https?:/i.test((i as HTMLAnchorElement).href ?? "")).length,
      }
    : null;
  return {
    reaches,
    expanded: el?.getAttribute("aria-expanded") ?? null,
    menu,
    framesShown: [...document.querySelectorAll("iframe")].filter(shownNow).length,
    sinceLoadMs: load && load.loadEventEnd > 0 ? Math.round(performance.now() - load.loadEventEnd) : null,
    readyState: document.readyState,
    visibility: document.visibilityState,
    focused: document.hasFocus(),
    connected: el?.isConnected ?? false,
    framework,
    dialogs: dialogs.length,
    dialogsShown: dialogs.filter(shownNow).length,
    textLength: (document.body?.innerText ?? document.body?.textContent ?? "").length,
    mutations,
  };
}
