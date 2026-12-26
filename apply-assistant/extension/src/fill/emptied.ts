/**
 * What a field filled earlier is like when it reads empty again at review. An Oracle
 * questionnaire's two dropdowns, both "set to" their answer, read empty at review and held a filled
 * page as "is empty again", and nothing recorded whether the field had been drawn again, had
 * emptied its box while showing the pick elsewhere, or had really lost it. Runs inside the form's
 * frame; self-contained. Only the page's own markup (tags, roles, class names, counts), never a value.
 */
export interface Emptied {
  readonly found: number; // elements the ref finds now: 0 is drawn again or gone
  readonly tag: string;
  readonly type: string | null;
  readonly role: string | null;
  readonly shown: boolean; // has a box on the page
  readonly typed: number; // characters in its own box (a search left in a dropdown, not a pick)
  readonly invalid: boolean; // the page marks it aria-invalid
  readonly expanded: string | null; // aria-expanded: its list still open
  /** Its list (aria-controls or aria-owns), when that is on the page: options and those marked picked. */
  readonly list: { readonly options: number; readonly picked: number } | null;
  /** Up to the next field around it: class names of parts that show text, where a pick may sit. */
  readonly beside: readonly string[];
}

export function readEmptied(ref: string): Emptied | null {
  let all: Element[];
  try {
    all = [...document.querySelectorAll(ref)];
  } catch {
    return null;
  }
  const el = all[0];
  if (!el)
    return { found: 0, tag: "", type: null, role: null, shown: false, typed: 0, invalid: false, expanded: null, list: null, beside: [] };
  const input = el as HTMLInputElement;
  const box = el.getBoundingClientRect();
  const listIds = `${el.getAttribute("aria-controls") ?? ""} ${el.getAttribute("aria-owns") ?? ""}`.split(/\s+/).filter(Boolean);
  const lists = listIds.map((id) => document.getElementById(id)).filter((l): l is HTMLElement => !!l);
  const options = lists.flatMap((l) => [...l.querySelectorAll("[role='option'], option")]);
  const picked = options.filter(
    (o) => o.getAttribute("aria-selected") === "true" || o.getAttribute("aria-checked") === "true" || (o as HTMLOptionElement).selected,
  );
  const beside = new Set<string>();
  let around = el.parentElement;
  for (let depth = 0; around && depth < 5 && beside.size < 12; depth++, around = around.parentElement) {
    if (around.querySelectorAll("input:not([type='hidden']), select, textarea").length > 1) break;
    for (const part of around.querySelectorAll("*")) {
      if (part === el || part.closest("script, style") || part.children.length) continue;
      if (!(part.textContent ?? "").trim()) continue;
      const name = `${part.tagName.toLowerCase()}${typeof part.className === "string" && part.className.trim() ? `.${part.className.trim().split(/\s+/).join(".")}` : ""}`;
      beside.add(name.slice(0, 80));
      if (beside.size >= 12) break;
    }
  }
  return {
    found: all.length,
    tag: el.tagName.toLowerCase(),
    type: el.tagName === "INPUT" ? input.type : null,
    role: el.getAttribute("role"),
    shown: box.width > 0 && box.height > 0,
    typed: typeof input.value === "string" ? input.value.length : 0,
    invalid: el.getAttribute("aria-invalid") === "true",
    expanded: el.getAttribute("aria-expanded"),
    list: lists.length ? { options: options.length, picked: picked.length } : null,
    beside: [...beside],
  };
}

/** One line for the trace: each emptied field and what it's like now. */
export function describeEmptied(
  fields: readonly { readonly label: string; readonly seen: Emptied | null }[],
): string {
  const one = ({ label, seen }: { label: string; seen: Emptied | null }) => {
    if (!seen) return `"${label}" couldn't be read`;
    if (!seen.found) return `"${label}": its ref finds nothing now (drawn again or gone)`;
    const parts = [
      `field ${[seen.tag, seen.type, seen.role].filter(Boolean).join(" ")}${seen.shown ? "" : " with no box"}`,
      `${seen.typed} character(s) in its box`,
      seen.list ? `its list has ${seen.list.options} option(s), ${seen.list.picked} marked picked` : "no list of its own on the page",
      seen.invalid ? "the page marks it invalid" : "",
      seen.beside.length ? `beside it: ${seen.beside.slice(0, 6).join(", ")}` : "nothing beside it shows text",
    ].filter(Boolean);
    return `"${label}": ${parts.join("; ")}`;
  };
  return `Read empty again at review: ${fields.map(one).join(" | ")}`.slice(0, 1_000);
}
