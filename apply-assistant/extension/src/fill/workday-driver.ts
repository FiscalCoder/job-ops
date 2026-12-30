import { pressEnter } from "./enter";
import type {
  ElementHandle,
  Page,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";
import type { PlanEntry } from "./supervisor";
import { bestFound, bestOptionAmong } from "./options";
import {
  bestOption,
  type FillOutcome,
  FORM_WAIT_MS,
  failed,
  OPTION_WAIT_MS,
  POLL_MS,
  READ_MS,
  type ResumeFile,
  selectionMatches,
  sleep,
  TrustedDriver,
  within,
} from "./trusted";

/**
 * Fills a Workday application (PHASE1_GREENHOUSE_PLAN.md §12G). The form only exists after you
 * sign in, one wizard page at a time (My Information, My Experience, Application Questions,
 * ...), so the run reads the page you're on, has the server plan it, fills it, and waits for
 * you to click Save and Continue. Built from the LPL Financial pages recorded on 2026-10-21:
 *
 * - each field sits in `data-automation-id="formField-<key>"`, whose `data-fkit-id` is the
 *   control's own id (the plan's ref); a required field's label carries an `<abbr>*</abbr>`;
 * - dropdowns are buttons that open a listbox (their choices only exist while open);
 * - "search" fields (How did you hear, Country Phone Code, Skills) take typed text + Enter and
 *   keep what you pick as tags;
 * - the resume upload on "Autofill with Resume" sits outside the field containers.
 */

export type WorkdayFieldKind =
  | "text"
  | "textarea"
  | "dropdown"
  | "search"
  | "radio"
  | "checkbox"
  | "date"
  | "file";

export interface WorkdayField {
  readonly ref: string;
  readonly key: string;
  readonly label: string;
  readonly kind: WorkdayFieldKind;
  readonly required: boolean;
  readonly options: readonly string[];
  /**
   * The whole question when its label is too long for `label`, which then keeps its start and
   * its end (the question itself, after a long preamble and a list of countries).
   */
  readonly fullLabel?: string;
}

/** A section with an Add button (Work Experience, Education, ...) and its entries so far. */
export interface WorkdaySection {
  readonly id: string;
  readonly label: string;
  readonly entries: number;
}

export interface WorkdayPage {
  readonly step: string;
  readonly fields: readonly WorkdayField[];
  readonly sections: readonly WorkdaySection[];
}

/** Entries to add before filling: Add clicks per section (the server's answer). */
export interface EntriesToAdd {
  readonly section: string;
  readonly count: number;
}

export const RESUME_REF = "file-upload-input-ref";
const UPLOAD = `input[type=file][data-automation-id="${RESUME_REF}"]`;
const UPLOAD_WAIT_MS = 15_000;
/** As many choices as a dropdown can have (Country lists ~250); the server takes up to this. */
const MAX_OPTIONS = 500;
/** How long a new page gets to replace the last one's fields (Workday swaps them in place). */
const NEW_PAGE_WAIT_MS = 10_000;
/**
 * An open list's choices. Not the tags a search field keeps what you picked as: Workday marks
 * those up as a listbox of options too ("selectedItemList").
 */
const OPEN_OPTIONS =
  "[role='listbox']:not([data-automation-id='selectedItemList']) [role='option']";
/** Workday's placeholder choice, and what a search shows when it finds nothing. */
const NOT_A_CHOICE = /^(select one|no items\.?|no results?( found)?\.?)$/i;
/** Words not worth searching for on their own. */
const STOP_WORDS = /^(and|the|for|with|of|in)$/i;
/** How many of an answer's words are searched for when the whole answer finds nothing. */
const MAX_SEARCH_WORDS = 4;
/** At most this many choices found across searches go to Claude. */
const MAX_FOUND = 300;
/** How long a search waits for the last search's list to give way to its own. */
const STALE_LIST_MS = 1_500;
/** How long Workday may take to pick a search's exact match by itself. */
const SELF_PICK_MS = 1_200;

/** How long a clicked radio or checkbox gets to show as selected before it's tried another way. */
const CHOICE_WAIT_MS = 1_000;

/** Workday's placeholder choice in every dropdown. */
const PLACEHOLDER = /^select one$/i;

const clean = (ref: string) => ref.replace(/["\\]/g, "");
const boxOf = (ref: string) =>
  ref === RESUME_REF
    ? UPLOAD
    : `[data-fkit-id="${clean(ref)}"], [data-automation-id="${clean(ref)}"]`;

/** The wizard step's name ("My Information"); runs inside the page. */
export function workdayStep(): string {
  return (
    document.querySelector("[data-automation-id='progressBarActiveStep']")
      ?.textContent ?? ""
  )
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^current step \d+ of \d+\s*/i, "");
}

/** The page's fields; runs inside the page, so it stays self-contained (no outside helpers). */
export function readWorkdayPage(): WorkdayPage {
  const text = (el: Element | null | undefined) =>
    (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  const step = text(
    document.querySelector("[data-automation-id='progressBarActiveStep']"),
  ).replace(/^current step \d+ of \d+\s*/i, "");
  const fields: WorkdayField[] = [];
  const seen = new Set<string>();
  for (const box of document.querySelectorAll<HTMLElement>(
    "[data-automation-id^='formField-']",
  )) {
    if (box.closest("header, nav, [data-automation-id='header']")) continue;
    if (typeof box.checkVisibility === "function" && !box.checkVisibility())
      continue;
    const marker = box.getAttribute("data-automation-id") ?? "";
    const ref = box.getAttribute("data-fkit-id") || marker;
    if (seen.has(ref)) continue;
    seen.add(ref);
    const labelEl = box.querySelector("legend, label");
    const radios = [
      ...box.querySelectorAll<HTMLInputElement>("input[type=radio]"),
    ];
    const checks = [
      ...box.querySelectorAll<HTMLInputElement>("input[type=checkbox]"),
    ];
    const optionLabel = (input: HTMLInputElement) =>
      text(
        input.id
          ? box.querySelector(`label[for="${CSS.escape(input.id)}"]`)
          : null,
      ) ||
      text(input.closest("label")) ||
      input.getAttribute("aria-label") ||
      input.value;
    let kind: WorkdayFieldKind;
    let options: string[] = [];
    if (box.querySelector("button[aria-haspopup='listbox']")) kind = "dropdown";
    else if (box.querySelector("[data-automation-id='multiSelectContainer']"))
      kind = "search";
    else if (radios.length) {
      kind = "radio";
      options = radios.map(optionLabel);
    } else if (checks.length) {
      kind = "checkbox";
      options = [...new Set(checks.map(optionLabel))];
    } else if (box.querySelector("[data-automation-id^='dateSection']"))
      kind = "date";
    else if (box.querySelector("input[type=file]")) {
      // Already attached (Autofill with Resume uploads it): nothing to do.
      if (box.querySelector("[data-automation-id='file-upload-successful']"))
        continue;
      // Optional extra documents, where the resume has its own upload: not the resume again.
      if (
        /^additional/i.test(ref) &&
        !labelEl?.querySelector("abbr") &&
        !box.querySelector("[aria-required='true']") &&
        document.querySelector("[data-fkit-id^='resumeAttachments']")
      )
        continue;
      kind = "file";
    } else if (box.querySelector("textarea")) kind = "textarea";
    else if (box.querySelector("input")) kind = "text";
    else continue;
    // A questionnaire's label can hold a preamble and a list of countries before its question:
    // cut at 500 it lost the question, so a long one keeps its start and its end, and goes whole too.
    const said = text(labelEl).replace(/\*$/, "").trim();
    const long = said.length > 500;
    fields.push({
      ref,
      key: marker.slice("formField-".length),
      label: long
        ? `${said.slice(0, 250).trim()} … ${said.slice(-245).trim()}`
        : text(labelEl).replace(/\*$/, "").trim().slice(0, 500),
      ...(long ? { fullLabel: said.slice(0, 8000) } : {}),
      kind,
      required:
        Boolean(labelEl?.querySelector("abbr")) ||
        Boolean(box.querySelector("[aria-required='true']")),
      options: options
        .map((o) => o.replace(/\*$/, "").trim().slice(0, 300))
        .slice(0, 500),
    });
  }
  // "Autofill with Resume": the upload sits outside the field containers, and once a file is
  // attached Workday shows it as uploaded (later pages then need nothing).
  const upload = document.querySelector(
    "input[type=file][data-automation-id='file-upload-input-ref']",
  );
  if (
    upload &&
    !upload.closest("[data-automation-id^='formField-']") &&
    !document.querySelector("[data-automation-id='file-upload-successful']")
  )
    fields.push({
      ref: "file-upload-input-ref",
      key: "resume",
      label: "Resume",
      kind: "file",
      required: false,
      options: [],
    });
  // Sections you add entries to (Work Experience, Education, ...): how many each has now.
  const sections = [
    ...document.querySelectorAll<HTMLElement>(
      "[role='group'][aria-labelledby$='-section']",
    ),
  ]
    .filter((group) => group.querySelector("[data-automation-id='add-button']"))
    .map((group) => {
      const id = group.getAttribute("aria-labelledby") ?? "";
      return {
        id,
        label: text(document.getElementById(id)),
        entries: group.querySelectorAll(
          "[role='group'][aria-labelledby$='-panel']",
        ).length,
      };
    });
  return { step, fields, sections };
}

/** What kind of control a field container holds; runs inside the page. */
function controlKind(box: Element | null): WorkdayFieldKind | null {
  if (!box) return null;
  if (box.matches("input[type=file]") || box.querySelector("input[type=file]"))
    return "file";
  if (box.querySelector("button[aria-haspopup='listbox']")) return "dropdown";
  if (box.querySelector("[data-automation-id='multiSelectContainer']"))
    return "search";
  if (box.querySelector("input[type=radio]")) return "radio";
  if (box.querySelector("input[type=checkbox]")) return "checkbox";
  if (box.querySelector("[data-automation-id^='dateSection']")) return "date";
  if (box.querySelector("textarea")) return "textarea";
  if (box.querySelector("input")) return "text";
  return null;
}

/** What a field shows now ("" when empty); runs inside the page. */
function shownValue(box: Element | null): string {
  if (!box) return "";
  const text = (el: Element | null | undefined) =>
    (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  const button = box.querySelector("button[aria-haspopup='listbox']");
  if (button) {
    const shown = text(button);
    return /^select one$/i.test(shown) ? "" : shown;
  }
  // A date shows "09" / "2025" (or "MM" / "YYYY" while empty) in its spin buttons.
  const parts = [
    ...box.querySelectorAll(
      "[data-automation-id='dateSectionMonth-display'], [data-automation-id='dateSectionDay-display'], [data-automation-id='dateSectionYear-display']",
    ),
  ].map(text);
  if (parts.length)
    return parts.some((p) => !/^\d+$/.test(p)) ? "" : parts.join("/");
  const multi = box.querySelector(
    "[data-automation-id='multiSelectContainer']",
  );
  if (multi)
    return [...multi.querySelectorAll("[data-automation-id='selectedItem']")]
      .map(text)
      .join(", ");
  const choices = [
    ...box.querySelectorAll<HTMLInputElement>(
      "input[type=radio], input[type=checkbox]",
    ),
  ];
  if (choices.length)
    return choices
      .filter((input) => input.checked)
      .map(
        (input) =>
          text(
            input.id
              ? box.querySelector(`label[for="${CSS.escape(input.id)}"]`)
              : null,
          ) || input.value,
      )
      .join(", ");
  const input = box.querySelector<HTMLInputElement>("textarea, input");
  return input?.value ?? "";
}

/**
 * An open list's choice as it reads, or null: hidden, or in a list another field's button holds
 * open (Workday can leave a list open after Escape). Runs inside the page.
 */
export function openLabel(el: Element, own: string): string | null {
  if ((el as HTMLElement).offsetParent === null) return null;
  const id = el.closest("[role='listbox']")?.id;
  const owner = id
    ? document.querySelector(
        `button[aria-haspopup='listbox'][aria-expanded='true'][aria-controls~="${CSS.escape(id)}"]`,
      )
    : null;
  if (owner && !(own && owner.closest(own))) return null;
  // A search field's results name the field they're for.
  const search = el.closest("[data-uxi-multiselect-id]")?.getAttribute("data-uxi-multiselect-id");
  const box = search ? document.getElementById(search) : null;
  if (box && own && !box.closest(own)) return null;
  return (el.textContent ?? "").replace(/\s+/g, " ").trim();
}

/** A dropdown whose own list still shows choices; runs inside the page. */
export function listStillOpen(button: Element): boolean {
  const list = document.getElementById(
    button.getAttribute("aria-controls") ?? "",
  );
  return (
    button.getAttribute("aria-expanded") === "true" &&
    [...(list?.querySelectorAll<HTMLElement>("[role='option']") ?? [])].some(
      (o) => o.offsetParent !== null,
    )
  );
}

/**
 * Search fields whose results are still open (Workday says "Expanded" for them), as the inputs'
 * ids; runs inside the page.
 */
export function openSearchInputs(): string[] {
  return [
    ...document.querySelectorAll("[data-automation-id='multiSelectContainer'] input[aria-describedby]"),
  ].flatMap((input) => {
    const hint = document.getElementById(input.getAttribute("aria-describedby") ?? "");
    return input.id && /^\s*expanded\s*$/i.test(hint?.textContent ?? "") ? [input.id] : [];
  });
}

/**
 * Workday after a guest's Submit: back on the career site, off the application, with the new
 * application's id in the address (`?Job_Application_ID=`). Some sites show only a box offering
 * an account there (its Password required), no words the confirmation check knows.
 */
export function guestApplied(url: string): boolean {
  try {
    const at = new URL(url);
    return Boolean(at.searchParams.get("Job_Application_ID")) && !/\/apply(\/|$)/i.test(at.pathname);
  } catch {
    return false;
  }
}

/** Picks the closest of a field's choices to your answer (Claude, on the server), or null. */
export type Chooser = (
  label: string,
  wanted: string,
  options: readonly string[],
) => Promise<string | null>;

export type SearchTerms = (
  label: string,
  wanted: string,
) => Promise<readonly string[]>;

/** The list pick made before for a question and your answer, without Claude; null when none. */
export type RememberedPick = (label: string, wanted: string) => Promise<string | null>;

export class WorkdayDriver extends TrustedDriver {
  readonly system = "workday" as const;
  /** Set by the run: used when a search finds nothing worded like your answer. */
  chooser: Chooser | null = null;
  /** Set by the run: broader words to search for when your answer's own words find nothing. */
  searchTerms: SearchTerms | null = null;
  rememberedPick: RememberedPick | null = null;

  protected readonly errorSelector =
    "[data-automation-id='errorMessage'], [data-automation-id='errorBanner'] li, [data-automation-id='inputAlert']";

  static async attach(page: Page): Promise<WorkdayDriver | null> {
    const deadline = Date.now() + FORM_WAIT_MS;
    while (Date.now() < deadline) {
      for (const frame of page.frames()) {
        const found = await frame
          .$("[data-automation-id='applyFlowPage']")
          .catch(() => null);
        if (found) return new WorkdayDriver(page, frame);
      }
      await sleep(400);
    }
    return null;
  }

  protected boxFor(ref: string): string {
    return boxOf(ref);
  }

  /** The confirmation as on any site; failing that, Workday's landing after a guest's Submit. */
  override async submitted(): Promise<boolean> {
    if (await super.submitted()) return true;
    return guestApplied(this.page.url());
  }

  /** The wizard step you're on ("" while Workday swaps pages). */
  step(): Promise<string> {
    // Bounded: a page that is navigating never answers, and the run would wait here silently.
    return within(() => this.frame.evaluate(workdayStep), READ_MS).catch(() => "");
  }

  /** The fields of the page read last, so a new page isn't mistaken for it while it loads. */
  private lastRefs: string | null = null;

  /**
   * The page's fields once they've settled: the same on two reads in a row, and not the last
   * page's (Workday shows the new step's name before it swaps the fields in).
   */
  private async settledPage(): Promise<WorkdayPage> {
    const deadline = Date.now() + NEW_PAGE_WAIT_MS;
    let previous: string | null = null;
    for (;;) {
      const page = await this.frame.evaluate(readWorkdayPage);
      const refs = page.fields.map((f) => f.ref).join("|");
      // The sections (Work Experience, Education) load after the first fields: they count
      // too, and My Experience without any isn't there yet (NCR showed 3 fields of 35).
      const shape = `${refs}#${page.sections.map((s) => `${s.id}:${s.entries}`).join(",")}`;
      const sectionsDue =
        /experience/i.test(page.step) && page.sections.length === 0;
      const settled =
        shape === previous &&
        refs !== this.lastRefs &&
        page.fields.length > 0 &&
        !sectionsDue;
      if (settled || Date.now() > deadline) {
        this.lastRefs = refs;
        return page;
      }
      previous = shape;
      await sleep(POLL_MS * 4);
    }
  }

  /** Fields on the page now that weren't there when it was read (an answer brought them). */
  async newFields(): Promise<string[]> {
    const known = new Set((this.lastRefs ?? "").split("|"));
    const page = await this.frame.evaluate(readWorkdayPage);
    return page.fields.map((f) => f.ref).filter((ref) => !known.has(ref));
  }

  /** The page's fields, with each dropdown's choices (read by opening it and closing it again). */
  async readPage(): Promise<WorkdayPage> {
    const page = await this.settledPage();
    const fields: WorkdayField[] = [];
    for (const field of page.fields) {
      if (field.kind !== "dropdown") {
        fields.push(field);
        continue;
      }
      const button = await this.frame.$(
        `[data-fkit-id="${clean(field.ref)}"] button[aria-haspopup='listbox']`,
      );
      this.own = boxOf(field.ref);
      const options = button ? await this.listChoices(button) : [];
      await this.page.keyboard.press("Escape");
      await sleep(POLL_MS);
      await this.closeLists();
      fields.push({
        ...field,
        options: options
          .filter((o) => !PLACEHOLDER.test(o))
          .map((o) => o.slice(0, 300))
          .slice(0, MAX_OPTIONS),
      });
    }
    await this.readEmptyAgain(fields);
    return { step: page.step, fields, sections: page.sections };
  }

  /**
   * Dropdowns whose list showed nothing in time, read once more after the others, reopened as a
   * fill does (scrolled into view, then from the keyboard). A questionnaire read right after it
   * appeared gave no choices at all, so a background-check consent found no 'agree' choice and
   * held the application; the same lists opened at the first click when filled.
   */
  private async readEmptyAgain(fields: WorkdayField[]): Promise<void> {
    for (const [i, field] of fields.entries()) {
      if (field.kind !== "dropdown" || field.options.length) continue;
      const button = await this.frame.$(
        `[data-fkit-id="${clean(field.ref)}"] button[aria-haspopup='listbox']`,
      );
      if (!button) continue;
      this.own = boxOf(field.ref);
      await this.closeLists();
      await this.reopen(button);
      const options = (await this.openChoices())?.labels ?? [];
      await this.page.keyboard.press("Escape");
      await sleep(POLL_MS);
      await this.closeLists();
      fields[i] = {
        ...field,
        options: options
          .filter((o) => !PLACEHOLDER.test(o))
          .map((o) => o.slice(0, 300))
          .slice(0, MAX_OPTIONS),
      };
    }
  }

  /** The field being read or filled: another field's list is never taken for its own. */
  private own = "";

  /**
   * Lists still open after Escape (Lowe's: Country's stayed open, so Phone Type read its choices
   * and clicks on the fields under it changed the country): Escape from the button itself, then
   * a click on it, then Tab away. Nothing is done when every list closed.
   */
  private async closeLists(): Promise<void> {
    await this.closeSearches();
    const opened = await this.frame
      .$$("button[aria-haspopup='listbox'][aria-expanded='true']")
      .catch(() => []);
    for (const button of opened) {
      const open = () => button.evaluate(listStillOpen).catch(() => false);
      if (!(await open())) continue;
      await button.focus().catch(() => undefined);
      await this.page.keyboard.press("Escape");
      await sleep(POLL_MS);
      if (!(await open())) continue;
      // Not where another open list lies over it: the click would pick from that list.
      const covered = await button
        .evaluate((el) => {
          el.scrollIntoView({ block: "center" });
          const r = el.getBoundingClientRect();
          const top = document.elementFromPoint(
            r.left + r.width / 2,
            r.top + r.height / 2,
          );
          return !top || !el.contains(top);
        })
        .catch(() => true);
      if (!covered) await button.click().catch(() => undefined);
      await sleep(POLL_MS);
      if (!(await open())) continue;
      await button.focus().catch(() => undefined);
      await this.page.keyboard.press("Tab");
      await sleep(POLL_MS);
    }
  }

  /**
   * A search field's results left open lie over the next field: Degree couldn't open
   * under School's, and everything after it failed. Escape in its box, then a click on the
   * page's own heading, then Tab; nothing is done when none is open.
   */
  private async closeSearches(): Promise<void> {
    const open = async () => (await this.frame.evaluate(openSearchInputs).catch(() => []))[0];
    const id = await open();
    if (!id) return;
    const input = await this.frame.$(`[id="${clean(id)}"]`);
    const ways = [
      async () => {
        await input?.focus();
        await this.page.keyboard.press("Escape");
      },
      async () => {
        const heading = await this.frame.$(
          "[data-automation-id='applyFlowPage'] :is(h2, h3, h4)",
        );
        await heading?.click();
      },
      async () => {
        await input?.focus();
        await this.page.keyboard.press("Tab");
      },
    ];
    for (const close of ways) {
      await close().catch(() => undefined);
      await sleep(POLL_MS * 2);
      if (!(await open())) return;
    }
  }

  /**
   * The open listbox's choices (labels and handles), once they stop changing. `pickedItself`:
   * true once the field took a pick with no list shown (a search's only match, picked by
   * Workday on Enter), so no list is waited for that never opens.
   */
  private async openChoices(pickedItself?: () => Promise<boolean>): Promise<{
    labels: string[];
    handles: ElementHandle[];
  } | null> {
    const deadline = Date.now() + OPTION_WAIT_MS;
    let previous = "";
    while (Date.now() < deadline) {
      await sleep(POLL_MS * 2);
      const handles: ElementHandle[] = [];
      const labels: string[] = [];
      for (const option of await this.frame.$$(OPEN_OPTIONS)) {
        const label = await option.evaluate(openLabel, this.own);
        if (label === null) continue;
        handles.push(option);
        labels.push(label);
      }
      if (!labels.length && pickedItself && (await pickedItself())) return null;
      const snapshot = labels.join("|");
      if (!labels.length || snapshot !== previous) {
        previous = snapshot;
        continue;
      }
      return { labels, handles };
    }
    return null;
  }

  private async listChoices(button: ElementHandle): Promise<string[]> {
    await button.click();
    return (await this.openChoices())?.labels ?? [];
  }

  /** Clicks the choice that best matches (your answer, then the plan's alternatives). */
  private async pickOpen(
    wanted: string,
    alternatives: readonly string[] = [],
  ): Promise<string | null> {
    const open = await this.openChoices();
    if (!open) return null;
    const usable = open.labels.map((l) => (PLACEHOLDER.test(l) ? "" : l));
    const index = bestOptionAmong(usable, [wanted, ...alternatives]);
    if (index === null) return null;
    await open.handles[index]?.click();
    await sleep(300);
    return open.labels[index] ?? null;
  }

  async fill(
    entry: PlanEntry,
    value: string | readonly string[] | null,
    resume?: ResumeFile,
  ): Promise<FillOutcome> {
    if (value === null) return { ok: false, reason: "Nothing to fill" };
    try {
      const box = boxOf(entry.ref);
      const kind = await this.frame.$eval(box, controlKind).catch(() => null);
      if (!kind)
        return {
          ok: false,
          reason: "Field not found on the page; fill it yourself",
        };
      const wanted = Array.isArray(value) ? value : [value as string];
      const first = wanted[0] ?? "";
      this.own = box;
      await this.closeLists();
      switch (kind) {
        case "file":
          return resume
            ? await this.upload(entry.ref, resume)
            : { ok: false, reason: "Tailored PDF not loaded" };
        case "dropdown":
          return await this.dropdown(entry.ref, first, entry.label, entry.alternatives);
        case "search":
          return await this.search(entry.ref, wanted, entry.label);
        case "radio":
        case "checkbox":
          return await this.choose(entry.ref, wanted);
        case "date":
          return await this.date(entry.ref, first);
        default: {
          const input = await this.frame.$(
            `:is(${box}) :is(textarea, input:not([type=hidden]))`,
          );
          if (!input)
            return { ok: false, reason: "Field not found on the page" };
          return await this.typeText(
            input,
            wanted.join(", "),
            /phoneNumber$/.test(entry.ref),
          );
        }
      }
    } catch (error) {
      return failed(error);
    }
  }

  private async dropdown(
    ref: string,
    wanted: string,
    label: string,
    alternatives: readonly string[] = [],
  ): Promise<FillOutcome> {
    const button = await this.frame.$(
      `:is(${boxOf(ref)}) button[aria-haspopup='listbox']`,
    );
    if (!button) return { ok: false, reason: "Dropdown not found" };
    const before = await this.readBackRef(ref);
    if (before && selectionMatches(before, wanted))
      return { ok: true, result: `already "${before}"` };
    await button.click();
    // The list didn't open, or showed nothing in time (a second Degree low on the page): once
    // more, scrolled into view, then from the keyboard.
    if (!(await this.openChoices())) await this.reopen(button);
    let picked = await this.pickOpen(wanted, alternatives);
    let note = "";
    // The list words it differently ("Fluent" vs "Fluent / Native Speaker"): Claude picks
    // among the list's own choices, or none when nothing there is your answer.
    if (!picked && this.chooser) {
      const choices = (await this.openChoices())?.labels.filter(
        (l) => !NOT_A_CHOICE.test(l),
      );
      const choice = choices?.length
        ? await this.chooser(label, wanted, choices)
        : null;
      if (choice) {
        picked = await this.pickOpen(choice);
        if (picked) note = ` (Claude picked the closest to "${wanted}")`;
      }
    }
    if (!picked) {
      await this.page.keyboard.press("Escape");
      await this.closeLists();
      return { ok: false, reason: `No choice matching "${wanted}"` };
    }
    const shown = await this.readBackRef(ref);
    return selectionMatches(shown, picked)
      ? { ok: true, result: `picked "${picked}"${note}` }
      : { ok: false, reason: `"${picked}" wasn't selected` };
  }

  /** A dropdown whose list didn't show: click it again in view; still nothing, ArrowDown. */
  private async reopen(button: ElementHandle): Promise<void> {
    await this.page.keyboard.press("Escape");
    await button
      .evaluate((el) => el.scrollIntoView({ block: "center" }))
      .catch(() => undefined);
    await sleep(300);
    await button.click().catch(() => undefined);
    if (await this.openChoices()) return;
    await button.focus().catch(() => undefined);
    await this.page.keyboard.press("ArrowDown");
  }

  /** The picks a search field keeps (its tags). */
  private tags(ref: string): Promise<string[]> {
    return this.frame
      .$$eval(
        `:is(${boxOf(ref)}) [data-automation-id='selectedItem']`,
        (items) => items.map((i) => (i.textContent ?? "").trim().toLowerCase()),
      )
      .catch(() => []);
  }

  private async chips(ref: string): Promise<number> {
    return (await this.tags(ref)).length;
  }

  /**
   * Workday picks a search's exact or only match by itself on Enter, a moment later; clicking it
   * then takes it off again (seen on every skill). True when that pick is there.
   */
  private async pickedItself(
    ref: string,
    before: readonly string[],
    label: string,
  ): Promise<boolean> {
    const wanted = label.trim().toLowerCase();
    const deadline = Date.now() + SELF_PICK_MS;
    for (;;) {
      const now = await this.tags(ref);
      if (now.includes(wanted) && !before.includes(wanted)) return true;
      if (Date.now() > deadline) return false;
      await sleep(POLL_MS);
    }
  }

  /** Takes off a tag Workday added by itself for a search that had no match of yours. */
  private async dropNewTag(ref: string, before: readonly string[]): Promise<void> {
    const at = (await this.tags(ref)).findIndex((t) => !before.includes(t));
    if (at < 0) return;
    const items = await this.frame.$$(`:is(${boxOf(ref)}) [data-automation-id='selectedItem']`);
    const remove = await items[at]?.$("[data-automation-id='DELETE_charm']");
    await remove?.click().catch(() => undefined);
    await sleep(POLL_MS * 2);
  }

  /** After a pick: until Workday shows it as a tag (else the next search lands mid-update). */
  private async untilKept(ref: string, before: number): Promise<void> {
    const deadline = Date.now() + OPTION_WAIT_MS;
    while ((await this.chips(ref)) <= before && Date.now() < deadline)
      await sleep(POLL_MS * 2);
  }

  /** Searches and picks, and never leaves the results open over the next field. */
  private async search(
    ref: string,
    wanted: readonly string[],
    label: string,
  ): Promise<FillOutcome> {
    try {
      return await this.searchFor(ref, wanted, label);
    } finally {
      await this.closeSearches();
    }
  }

  /** What a one-answer search field shows, when that is your answer (as the list words it). */
  private async answered(ref: string, wanted: string): Promise<string | null> {
    const shown = await this.readBackRef(ref);
    return shown ? bestFound([shown], wanted) : null;
  }

  /** Type, Enter, pick the best result; a category opens its own list, so pick again there. */
  private async searchFor(
    ref: string,
    wanted: readonly string[],
    label: string,
  ): Promise<FillOutcome> {
    const picked: string[] = [];
    const notes: string[] = [];
    const input = () =>
      this.frame.$(
        `:is(${boxOf(ref)}) [data-automation-id='multiSelectContainer'] input`,
      );
    for (const item of wanted) {
      if (selectionMatches(await this.readBackRef(ref), item)) {
        picked.push(item);
        continue;
      }
      const already = wanted.length === 1 ? await this.answered(ref, item) : null;
      if (already) return { ok: true, result: `already "${already}"` };
      const box = await input();
      if (!box) return { ok: false, reason: "Search box not found" };
      const tags = await this.chips(ref);
      let chosen = await this.searchAndPick(
        ref,
        box,
        item,
        wanted.length === 1,
      );
      // One answer (Field of Study, School) that the list words differently: every search's
      // results, then the best of them all.
      if (!chosen && wanted.length === 1 && this.chooser) {
        const found = await this.pickWithClaude(ref, box, label, item);
        chosen = found?.picked ?? null;
        if (found) notes.push(found.how);
      }
      // Nothing found: don't leave the text for the next search to be typed onto.
      if (!chosen) await this.focusAndClear(box);
      if (chosen) {
        picked.push(chosen);
        // Several (skills): the tag must be there before the next search starts.
        if (wanted.length > 1) await this.untilKept(ref, tags);
      }
    }
    // A pick that didn't become a tag (Workday was still busy with the last one): once more.
    if (wanted.length > 1) {
      const shownNow = await this.readBackRef(ref);
      for (const lost of picked.filter((p) => !selectionMatches(shownNow, p))) {
        const box = await input();
        if (!box) break;
        const tags = await this.chips(ref);
        if (await this.searchAndPick(ref, box, lost, false))
          await this.untilKept(ref, tags);
        else await this.focusAndClear(box);
      }
    }
    const shown = await this.readBackRef(ref);
    const kept = picked.filter((p) => selectionMatches(shown, p));
    if (
      kept.length === 0 ||
      (wanted.length === 1 && kept.length < picked.length)
    )
      return {
        ok: false,
        reason: `No result matching "${wanted.join(", ")}" was kept`,
      };
    // Several (skills): Workday's list may not have every one; what it has is enough.
    const notFound = wanted.length - kept.length;
    if (notFound) notes.push(`${notFound} not in Workday's list`);
    return {
      ok: true,
      result: `picked "${shown}"${notes.length ? ` (${notes.join("; ")})` : ""}`,
    };
  }

  /**
   * Types text into a search box, presses Enter and waits for its results. `singleRef`: a field
   * holding one answer, whose only match Workday picks by itself with no list shown.
   */
  private async results(input: ElementHandle, text: string, singleRef?: string) {
    // The last search's list may still show: wait for this search's own (or a moment).
    const stale = (await this.shownChoices()).join("|");
    // What the field holds before this search: a search with one match changes it, no list shown.
    const heldBefore = singleRef ? await this.readBackRef(singleRef) : "";
    await this.focusAndClear(input);
    await this.page.keyboard.sendCharacter(text.slice(0, 60));
    await pressEnter(this.page, this.frame);
    const deadline = Date.now() + STALE_LIST_MS;
    while (
      stale &&
      Date.now() < deadline &&
      (await this.shownChoices()).join("|") === stale
    )
      await sleep(POLL_MS);
    const open = await this.openChoices(
      singleRef
        ? async () => (await this.readBackRef(singleRef)) !== heldBefore
        : undefined,
    );
    this.lastResults = open?.labels.filter((l) => !NOT_A_CHOICE.test(l)) ?? [];
    return open;
  }

  /** What the last search listed: kept, so a later choice can be made from it too. */
  private lastResults: readonly string[] = [];

  /** The choices an open list shows right now (no waiting). */
  private async shownChoices(): Promise<string[]> {
    try {
      const options = await this.frame.$$(OPEN_OPTIONS);
      const labels = await Promise.all(
        options.map((option) => option.evaluate(openLabel, this.own)),
      );
      return labels.filter((label) => label !== null);
    } catch {
      return [];
    }
  }

  /** Clicks the result that best matches; a category opens its own list, so picks again there. */
  private async pickResult(
    ref: string,
    open: { labels: string[]; handles: ElementHandle[] },
    wanted: string,
    before: readonly string[],
  ): Promise<string | null> {
    const usable = open.labels.map((l) => (NOT_A_CHOICE.test(l) ? "" : l));
    const index = bestOption(usable, wanted);
    if (index === null) return null;
    const label = open.labels[index] ?? "";
    const only = usable.filter(Boolean).length === 1;
    if (
      (only || label.trim().toLowerCase() === wanted.trim().toLowerCase()) &&
      (await this.pickedItself(ref, before, label))
    )
      return label;
    await open.handles[index]?.click();
    await sleep(300);
    const chosen = open.labels[index] ?? null;
    if (!chosen) return null;
    // Kept as a tag (Workday may take a moment), or a category that opened its own list:
    // whichever shows first (not a fixed wait for a list that may never open).
    const deadline = Date.now() + OPTION_WAIT_MS;
    while (Date.now() < deadline) {
      if (selectionMatches(await this.readBackRef(ref), chosen)) return chosen;
      if ((await this.shownChoices()).length)
        return (await this.pickOpen(wanted)) ?? chosen;
      await sleep(POLL_MS);
    }
    return chosen;
  }

  /**
   * Your answer isn't in the list as such (Field of Study differs by company). Every search's
   * results are kept: your whole answer's (already searched), its main words', then broader
   * words Claude suggests and "Other". The best of all of them is picked at the end: your
   * answer as the list words it or the same words in another order, else Claude's pick of
   * everything seen (or nothing, when none is your answer).
   */
  private async pickWithClaude(
    ref: string,
    input: ElementHandle,
    label: string,
    wanted: string,
  ): Promise<{ picked: string; how: string } | null> {
    const chooser = this.chooser;
    if (!chooser) return null;
    const found = new Set<string>(this.lastResults);
    const before = await this.readBackRef(ref);
    const searched = new Set<string>([wanted.toLowerCase()]);
    const collect = async (terms: readonly string[]) => {
      for (const term of terms) {
        if (searched.has(term.toLowerCase())) continue;
        searched.add(term.toLowerCase());
        const open = await this.results(input, term, ref);
        await this.page.keyboard.press("Escape");
        for (const l of open?.labels ?? [])
          if (!NOT_A_CHOICE.test(l)) found.add(l);
        // A search with one result: Workday picked it by itself and showed no list. It's kept
        // when it is your answer ("… University" for "… College"), else it's one more choice seen.
        const kept = await this.readBackRef(ref);
        if (kept && kept !== before) found.add(kept);
        if (kept && bestFound([kept], wanted)) return;
      }
    };
    // Picked before for this question and answer (on any form): searched first, no Claude.
    const remembered = await this.rememberedPick?.(label, wanted).catch(() => null);
    if (remembered) {
      await collect([remembered]);
      const again = bestFound([...found], remembered);
      // Already picked by Workday itself (its only match): not searched for once more.
      if (again && selectionMatches(await this.readBackRef(ref), again))
        return { picked: again, how: `picked "${again}" as before for "${wanted}" (no Claude call)` };
      if (again) {
        const picked = await this.searchAndPick(ref, input, again, true);
        if (picked)
          return { picked, how: `picked "${picked}" as before for "${wanted}" (no Claude call)` };
      }
    }
    await collect(
      [
        ...new Set(
          wanted
            .split(/[^\p{L}\p{N}+#.]+/u)
            .filter((w) => w.length > 2 && !STOP_WORDS.test(w)),
        ),
      ].slice(0, MAX_SEARCH_WORDS),
    );
    let choice = bestFound([...found], wanted);
    let how = `picked "${choice}" for "${wanted}" from ${found.size} results`;
    if (!choice) {
      const broader = this.searchTerms
        ? await this.searchTerms(label, wanted).catch(() => [])
        : [];
      // "Other" last: a school or employer that isn't listed is entered as Other.
      await collect([...broader, "Other"]);
      choice = bestFound([...found], wanted);
      if (!choice && found.size > 0) {
        choice = await chooser(label, wanted, [...found].slice(0, MAX_FOUND));
        how = `Claude picked the closest to "${wanted}" of ${found.size} results`;
      }
    }
    if (choice && selectionMatches(await this.readBackRef(ref), choice))
      return { picked: choice, how };
    const picked = choice ? await this.searchAndPick(ref, input, choice, true) : null;
    if (!picked) await this.dropPick(ref, before);
    return picked ? { picked, how } : null;
  }

  /** Takes off a pick Workday made by itself that isn't your answer: never left as if it were. */
  private async dropPick(ref: string, before: string): Promise<void> {
    if ((await this.readBackRef(ref)) === before) return;
    const remove = await this.frame.$(
      `:is(${boxOf(ref)}) [data-automation-id='selectedItem'] [data-automation-id='DELETE_charm']`,
    );
    await remove?.click().catch(() => undefined);
    await sleep(POLL_MS * 2);
  }

  /**
   * Searches and picks the best result. `single`: a field holding one answer, which Workday
   * picks by itself on Enter when the search has exactly one match (no list opens).
   */
  private async searchAndPick(
    ref: string,
    input: ElementHandle,
    text: string,
    single: boolean,
  ): Promise<string | null> {
    const before = await this.tags(ref);
    const open = await this.results(input, text, single ? ref : undefined);
    const picked = open ? await this.pickResult(ref, open, text, before) : null;
    await this.page.keyboard.press("Escape");
    if (picked) return picked;
    if (!single) {
      // Its only match, picked by Workday with no list shown: yours, or taken off again.
      const added = (await this.tags(ref)).find((t) => !before.includes(t));
      if (added && bestOption([added], text) !== null) return added;
      if (added) await this.dropNewTag(ref, before);
      return null;
    }
    const shown = await this.readBackRef(ref);
    return selectionMatches(shown, text) ? shown : null;
  }

  /**
   * Puts the cursor in a search box (the click can land on its frame) and empties it: its
   * text is selected directly, since Ctrl+A doesn't select it on Workday.
   */
  private async focusAndClear(input: ElementHandle): Promise<void> {
    await input.click().catch(() => undefined);
    const left = await input.evaluate((el) => {
      const box = el as HTMLInputElement;
      if (document.activeElement !== box) box.focus();
      box.select();
      return box.value.length;
    });
    if (left === 0) return;
    await this.page.keyboard.press("Backspace");
    // Still text (the selection didn't hold): delete it from the end, one key at a time.
    const still = await input.evaluate((el) => {
      const box = el as HTMLInputElement;
      box.setSelectionRange(box.value.length, box.value.length);
      return box.value.length;
    });
    for (let i = 0; i < still; i++) await this.page.keyboard.press("Backspace");
  }

  /** Types a date into its spin buttons: "09/2025" (month and year) or "2019" (year only). */
  private async date(ref: string, wanted: string): Promise<FillOutcome> {
    // A full date ("2027-03-15" from your answer bank, or "03/15/2027"): month, day and year.
    const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(wanted.trim());
    const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(wanted.trim());
    const full = iso ? [iso[2], iso[3], iso[1]] : us ? [us[1], us[2], us[3]] : null;
    if (full) {
      const [m, d, y] = full.map((n = "") => n.padStart(2, "0"));
      return this.fullDate(ref, m ?? "", d ?? "", y ?? "");
    }
    const [month, year] = wanted.includes("/")
      ? wanted.split("/")
      : [null, wanted];
    const box = `:is(${boxOf(ref)})`;
    const parts: [string, string | null | undefined][] = [
      ["dateSectionMonth", month],
      ["dateSectionYear", year],
    ];
    for (const [part, digits] of parts) {
      if (!digits) continue;
      // The spin button's input has no size: you click the "MM" / "YYYY" it shows instead.
      const input = await this.frame.$(
        `${box} [data-automation-id='${part}-input']`,
      );
      const display = await this.frame.$(
        `${box} [data-automation-id='${part}-display']`,
      );
      if (!input) return { ok: false, reason: "Date box not found" };
      await display?.click().catch(() => undefined);
      await input.evaluate((el) => {
        if (document.activeElement !== el) (el as HTMLElement).focus();
      });
      await this.page.keyboard.type(digits);
      await sleep(150);
    }
    await this.page.keyboard.press("Tab");
    const shown = await this.readBackRef(ref);
    const same = (a: string) => a.replace(/^0/, "").replace(/\/0/, "/");
    return same(shown) === same(wanted)
      ? { ok: true, result: `set to ${shown}` }
      : { ok: false, reason: `Date shows "${shown || "empty"}"` };
  }

  /**
   * A full date into its Month / Day / Year spin buttons, each found by name (a tenant may show
   * them as DD/MM/YYYY); a date without a day box gets month and year.
   */
  private async fullDate(
    ref: string,
    month: string,
    day: string,
    year: string,
  ): Promise<FillOutcome> {
    const box = `:is(${boxOf(ref)})`;
    const parts: [string, string][] = [
      ["dateSectionMonth", month],
      ["dateSectionDay", day],
      ["dateSectionYear", year],
    ];
    const typed: string[] = [];
    const digitsTyped: string[] = [];
    for (const [part, digits] of parts) {
      const input = await this.frame.$(
        `${box} [data-automation-id='${part}-input']`,
      );
      if (!input && part === "dateSectionDay") continue;
      if (!input) return { ok: false, reason: "Date box not found" };
      const display = await this.frame.$(
        `${box} [data-automation-id='${part}-display']`,
      );
      await display?.click().catch(() => undefined);
      await input.evaluate((el) => {
        if (document.activeElement !== el) (el as HTMLElement).focus();
      });
      await this.page.keyboard.type(digits);
      await sleep(150);
      typed.push(part);
      digitsTyped.push(digits);
    }
    await this.page.keyboard.press("Tab");
    const shown: string[] = [];
    for (const part of typed) {
      const display = await this.frame.$(
        `${box} [data-automation-id='${part}-display']`,
      );
      shown.push(
        (await display
          ?.evaluate((el) => (el.textContent ?? "").trim())
          .catch(() => "")) ?? "",
      );
    }
    const text = shown.join("/");
    const same =
      shown.length === typed.length &&
      shown.every(
        (s, i) => /^\d+$/.test(s) && Number(s) === Number(digitsTyped[i]),
      );
    return same
      ? { ok: true, result: `set to ${text}` }
      : { ok: false, reason: `Date shows "${text || "empty"}"` };
  }

  /** Clicks Add in each section until it has as many entries as asked for. */
  async addEntries(add: readonly EntriesToAdd[]): Promise<void> {
    for (const { section, count } of add) {
      const group = `[role='group'][aria-labelledby="${clean(section)}"]`;
      const entries = () =>
        this.frame
          .$$eval(
            `${group} [role='group'][aria-labelledby$='-panel']`,
            (l) => l.length,
          )
          .catch(() => 0);
      for (let i = 0; i < count; i++) {
        const buttons = await this.frame.$$(
          `${group} [data-automation-id='add-button']`,
        );
        const button = buttons.at(-1);
        if (!button) break;
        const before = await entries();
        await button.click();
        const deadline = Date.now() + OPTION_WAIT_MS;
        while ((await entries()) <= before && Date.now() < deadline)
          await sleep(POLL_MS * 2);
      }
    }
  }

  private async choose(
    ref: string,
    wanted: readonly string[],
  ): Promise<FillOutcome> {
    const choices = await this.frame.$$eval(
      `:is(${boxOf(ref)}) :is(input[type=radio], input[type=checkbox])`,
      (inputs) =>
        inputs.map((input) => {
          const el = input as HTMLInputElement;
          const label = el.id
            ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`)
            : el.closest("label");
          return {
            id: el.id,
            label: (label?.textContent ?? el.value)
              .replace(/\s+/g, " ")
              .trim()
              .replace(/\*$/, "")
              .trim(),
            checked: el.checked,
          };
        }),
    );
    const labels = choices.map((c) => c.label);
    const picked: string[] = [];
    for (const item of wanted) {
      const index = bestOption(labels, item);
      const choice = index === null ? undefined : choices[index];
      if (!choice) continue;
      if (!choice.checked) {
        const target =
          (choice.id
            ? await this.frame.$(`label[for="${clean(choice.id)}"]`)
            : null) ??
          (await this.frame.$(
            `:is(${boxOf(ref)}) :is(input[type=radio], input[type=checkbox])`,
          ));
        await target?.click();
        await sleep(200);
        await this.clickAgain(ref, index ?? 0);
      }
      picked.push(choice.label);
    }
    if (picked.length === 0)
      return { ok: false, reason: `No choice matching "${wanted.join(", ")}"` };
    const shown = await this.readBackRef(ref);
    const missing = picked.filter((p) => !selectionMatches(shown, p));
    return missing.length
      ? { ok: false, reason: `"${missing.join(", ")}" didn't stay selected` }
      : {
          ok: true,
          result: `picked ${picked.map((p) => `"${p}"`).join(", ")}`,
        };
  }

  /** A choice its label's click didn't select: the input itself, then Space on it. */
  private async clickAgain(ref: string, index: number): Promise<void> {
    const input = () =>
      this.frame
        .$$(`:is(${boxOf(ref)}) :is(input[type=radio], input[type=checkbox])`)
        .then((inputs) => inputs[index]);
    // Workday may take a moment to show it: never clicked again while it might still turn on.
    const selected = async () => {
      const deadline = Date.now() + CHOICE_WAIT_MS;
      for (;;) {
        const on = await (await input())
          ?.evaluate((el) => (el as HTMLInputElement).checked)
          .catch(() => false);
        if (on || Date.now() > deadline) return on === true;
        await sleep(POLL_MS);
      }
    };
    if (await selected()) return;
    await (await input())?.click().catch(() => undefined);
    if (await selected()) return;
    await (await input())?.focus().catch(() => undefined);
    await this.page.keyboard.press("Space");
    await selected();
  }

  /**
   * Attaches the tailored resume to the upload (the one on Autofill with Resume, or a field's
   * own, e.g. My Experience's Resume/CV) and waits for Workday to show it as uploaded.
   */
  private async upload(ref: string, resume: ResumeFile): Promise<FillOutcome> {
    const box = ref === RESUME_REF ? "body" : `:is(${boxOf(ref)})`;
    const attached = await this.attachFile(`${box} ${UPLOAD}`, resume);
    if (!attached.ok) return attached;
    const deadline = Date.now() + UPLOAD_WAIT_MS;
    while (Date.now() < deadline) {
      const done = await this.frame
        .$(`${box} [data-automation-id='file-upload-successful']`)
        .catch(() => null);
      if (done) return attached;
      await sleep(POLL_MS * 4);
    }
    return {
      ok: false,
      reason: "Workday didn't confirm the upload; check it on the page",
    };
  }

  /** A list field has a pick (a tag, a chosen option); text typed into its box isn't one. */
  async hasPick(ref: string): Promise<boolean> {
    const kind = await this.frame.$eval(boxOf(ref), controlKind).catch(() => null);
    if (kind !== "search" && kind !== "dropdown") return true;
    return (await this.readBackRef(ref)).trim() !== "";
  }

  private readBackRef(ref: string): Promise<string> {
    return this.frame.$eval(boxOf(ref), shownValue).catch(() => "");
  }

  async readBack(entry: PlanEntry): Promise<string> {
    if (entry.type === "file") return "";
    return this.readBackRef(entry.ref);
  }
}
