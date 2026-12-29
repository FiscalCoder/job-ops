/**
 * What the page shows when Submit got no confirmation. Two sends on a careers site's own form were
 * held as "No confirmation after Submit" with nothing else said, and the trace couldn't tell whether
 * the site refused them with a message the driver's error selector doesn't cover (a validation
 * message under a class of the site's own), marked fields invalid, or confirmed in words the run
 * doesn't know. Told before the hold, which is unchanged.
 * Runs inside the form's frame; self-contained. Only the page's own words, never a field's value.
 */
export interface UnseenMessage {
  readonly text: string;
  readonly tag: string;
  readonly cls: string; // its class (or id), what a selector would need
}

export interface UnseenErrors {
  readonly messages: readonly UnseenMessage[]; // error-like, shown, not caught by the driver's selector
  readonly invalid: readonly string[]; // shown fields marked invalid: their labels
  readonly headings: readonly string[]; // shown headings, or words that read as a confirmation
}

export function readUnseenErrors(errorSelector: string): UnseenErrors {
  const LIMIT_IN = 8;
  const squash = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").trim();
  const shown = (el: Element) => {
    const b = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return b.width > 1 && b.height > 1 && s.visibility !== "hidden" && s.display !== "none";
  };
  const caught = (el: Element) => {
    try {
      return errorSelector !== "" && el.closest(errorSelector) !== null;
    } catch {
      return false;
    }
  };
  const named = (el: Element) => `${typeof el.className === "string" ? el.className : ""} ${el.id}`;
  const ERROR_NAME = /err|invalid|warn|valid/i;
  const ERROR_WORDS =
    /^please (enter|select|provide|fill|choose|specify|upload|check)\b|\b(is|are) (required|invalid|mandatory|not valid)\b|^(invalid|required)\b|\bnot a valid\b|\bmust (be|have|contain)\b/i;
  const messages: UnseenMessage[] = [];
  const texts = new Set<string>();
  for (const el of document.querySelectorAll<HTMLElement>("body *")) {
    if (messages.length >= LIMIT_IN) break;
    if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "OPTION", "SELECT", "TEXTAREA", "INPUT"].includes(el.tagName))
      continue;
    const text = squash(el.textContent);
    if (!text || text.length > 160 || texts.has(text)) continue;
    // The innermost element holding the words: a wrapper with the same text is left for its child.
    if ([...el.children].some((c) => squash(c.textContent) === text)) continue;
    if (!ERROR_NAME.test(named(el)) && !ERROR_WORDS.test(text)) continue;
    if (caught(el) || !shown(el)) continue;
    texts.add(text);
    messages.push({ text: text.slice(0, 120), tag: el.tagName.toLowerCase(), cls: squash(named(el)).slice(0, 80) });
  }
  const labelOf = (el: HTMLElement) =>
    squash(
      (el.id && [...document.querySelectorAll("label")].find((l) => l.htmlFor === el.id)?.textContent) ||
        el.getAttribute("aria-label") ||
        el.closest("label")?.textContent ||
        el.getAttribute("placeholder") ||
        el.getAttribute("name") ||
        "",
    ).slice(0, 60);
  const invalid = [
    ...document.querySelectorAll<HTMLElement>("[aria-invalid='true'], input:invalid, select:invalid, textarea:invalid"),
  ]
    .filter((el) => (el as HTMLInputElement).type !== "hidden" && shown(el))
    .map(labelOf)
    .filter(Boolean)
    .slice(0, LIMIT_IN);
  const THANKS = /thank you|thanks for|application (has been |was )?(received|submitted)|successfully (applied|submitted)/i;
  const headings = [
    ...document.querySelectorAll<HTMLElement>("h1, h2, h3, [role='heading'], [role='status'], [aria-live]"),
    ...[...document.querySelectorAll<HTMLElement>("body *")].filter(
      (el) => el.children.length === 0 && THANKS.test(el.textContent ?? ""),
    ),
  ]
    .filter(shown)
    .map((el) => squash(el.textContent).slice(0, 80))
    .filter((t, i, all) => t && all.indexOf(t) === i)
    .slice(0, 5);
  return { messages, invalid: [...new Set(invalid)], headings };
}

/** One line for the trace: what the page shows after a Submit that got no confirmation. */
export function describeUnseenErrors(seen: UnseenErrors): string {
  const messages =
    seen.messages.map((m) => `"${m.text}" (${m.tag}${m.cls ? ` ${m.cls}` : ""})`).join(", ") || "none";
  return `After Submit the page shows error-like words the driver's error selector doesn't cover: ${messages}; fields marked invalid: ${seen.invalid.map((l) => `"${l}"`).join(", ") || "none"}; headings: ${seen.headings.map((h) => `"${h}"`).join(", ") || "none"}`;
}
