import type {
  ElementHandle,
  Frame,
  HTTPRequest,
  HTTPResponse,
  Page,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";
import { captureDom, type DomCapture, MAX_DOM_CHARS } from "../trace/dom";
import { plainUrl } from "./run-trace";
import { readUploadConsent } from "./upload-consent";
import { MAX_SNAPSHOT, trimmedForm } from "./form-snapshot";
import { fitToLength } from "./fit-length";
import { checkControls } from "./locate";
import { type OperateApi, operateField } from "./operate";
import { keptNumber, sameNumber, sleep } from "./options";
import { rescueField, type SiteHelp } from "./site-help";
import type { PlanEntry } from "./supervisor";
import { readUnseenErrors, type UnseenErrors } from "./unseen-errors";

/**
 * What every application system's driver shares: trusted input through CDP (chrome.debugger),
 * the only input React forms keep; read-back after each action; highlighting; file attach;
 * spotting problems and the confirmation page. No driver can submit: they only click fields,
 * their options, and the tab that reveals a form.
 */

export type FillOutcome =
  | {
      readonly ok: true;
      readonly result: string;
      /** What the field took, when it isn't the planned answer: planned from the start next time. */
      readonly chose?: string | readonly string[];
    }
  | { readonly ok: false; readonly reason: string };

export interface ResumeFile {
  readonly base64: string;
  readonly name: string;
}

/** The controller's view of a form, whatever the system. */
export interface FormDriver {
  highlight(ref: string | null, badge: string): Promise<void>;
  /** Of these fields, the one you're on in the page (focus inside its box); null if none. */
  focusedOf?(refs: readonly string[]): Promise<string | null>;
  /** Empties an upload (a file put in the wrong one); false when it couldn't. */
  clearFile?(ref: string): Promise<boolean>;
  fill(
    entry: PlanEntry,
    value: string | readonly string[] | null,
    resume?: ResumeFile,
  ): Promise<FillOutcome>;
  /** What the field shows now ("" when empty), to catch fields that were cleared again. */
  readBack(entry: PlanEntry): Promise<string>;
  /** Validation messages and visible CAPTCHAs: things a person has to look at. */
  // `again`: a second look (see stillShown) that counts old screen-reader announcements as said and throws when it can't read.
  problems(again?: boolean): Promise<string[]>;
  /** Why the page marks this field invalid (its own message), or null when it doesn't. */
  invalid?(ref: string): Promise<string | null>;
  /** True once the system shows its confirmation (you clicked Submit). */
  submitted(): Promise<boolean>;
  /** The form's frame as markup with current values, for the run trace. */
  dom(): Promise<DomCapture>;
  /** A field fill() couldn't set: other ways to set it (saved steps, Claude); null if none ran. */
  rescue?(
    entry: PlanEntry,
    value: string | readonly string[] | null,
    failure: string,
  ): Promise<FillOutcome | null>;
  /** "Let Claude do it" on a field that failed. */
  operate?(
    entry: PlanEntry,
    value: string | readonly string[] | null,
    failure: string,
    api: OperateApi,
    stopped: () => boolean,
  ): Promise<FillOutcome>;
}

export {
  bestOption,
  digits,
  FORM_WAIT_MS,
  OPTION_WAIT_MS,
  POLL_MS,
  rankOption,
  selectionMatches,
  sleep,
} from "./options";

export const failed = (error: unknown): FillOutcome => ({
  ok: false,
  reason: `Couldn't fill: ${error instanceof Error ? error.message : String(error)}`,
});

/** A read of a frame that was swapped out (the page reloaded) can wait forever: it gives up. */
export const READ_MS = 10_000;

/**
 * What `read` resolves to, or an error once `ms` pass. A swapped-out frame throws at once
 * ("detached Frame"): that's a rejection here too.
 */
export async function within<T>(read: () => Promise<T>, ms: number): Promise<T> {
  const promise = read();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("the page didn't answer; it may have reloaded")),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** How long after a file goes in the page gets to start sending it to its site. */
export const UPLOAD_START_MS = 1_000;
/** How long a started upload gets to answer; still going after that, the file counts as in. */
export const UPLOAD_ANSWER_MS = 15_000;
const UPLOAD_POLL_MS = 100;
/** A request carrying a file: its content type, or an upload address. */
const FILE_BODY = /multipart\/form-data|application\/(pdf|octet-stream)/i;
const UPLOAD_PATH = /upload|attach|resume|\bcv\b|file|document/i;

/**
 * Watches the page's requests from just before a file goes in: the site's own upload of it (a
 * POST or PUT from the page's scripts sent as a file, holding its name, or to an upload address).
 * `refused()` says what the site answered when it refused it (an HTTP error, a failed request),
 * else null: nothing sent within `startMs`, accepted, or still going after `answerMs`. Others
 * (a tracker's error) never count. A page that can't be watched never refuses.
 */
export function watchUpload(
  page: Pick<Page, "on" | "off"> | undefined,
  name: string,
  startMs = UPLOAD_START_MS,
  answerMs = UPLOAD_ANSWER_MS,
): { refused(): Promise<string | null>; stop(): void } {
  const pending = new Set<HTTPRequest>();
  let started = false;
  let refusal: string | null = null;
  const carriesFile = (request: HTTPRequest) => {
    if (!["xhr", "fetch"].includes(request.resourceType()) || /^(GET|HEAD|OPTIONS)$/i.test(request.method()))
      return false;
    const headers = Object.entries(request.headers());
    const type = headers.find(([key]) => key.toLowerCase() === "content-type")?.[1] ?? "";
    const path = plainUrl(request.url()).replace(/^\w+:\/\/[^/]*/, "");
    return FILE_BODY.test(type) || (request.postData() ?? "").includes(name) || UPLOAD_PATH.test(path);
  };
  const onRequest = (request: HTTPRequest) => {
    if (carriesFile(request)) started = Boolean(pending.add(request));
  };
  const onResponse = (response: HTTPResponse) => {
    if (pending.delete(response.request()) && response.status() >= 400)
      refusal ??= `${response.status()} from ${plainUrl(response.url())}`;
  };
  const onFailed = (request: HTTPRequest) => {
    const reason = request.failure()?.errorText ?? "failed";
    if (pending.delete(request) && reason !== "net::ERR_ABORTED")
      refusal ??= `${reason} at ${plainUrl(request.url())}`;
  };
  const listeners = [["request", onRequest], ["response", onResponse], ["requestfailed", onFailed]] as const;
  let watching = false;
  try {
    for (const [kind, fn] of listeners) page?.on(kind, fn as never);
    watching = page !== undefined;
  } catch {}
  const stop = () => {
    if (watching) for (const [kind, fn] of listeners) page?.off(kind, fn as never);
    watching = false;
  };
  const until = async (done: () => boolean, ms: number) => {
    for (const end = Date.now() + ms; !done() && Date.now() < end; )
      await sleep(UPLOAD_POLL_MS);
  };
  return {
    async refused() {
      if (watching) {
        await until(() => started || refusal !== null, startMs);
        if (started) await until(() => !pending.size || refusal !== null, answerMs);
      }
      stop();
      return refusal;
    },
    stop,
  };
}

/** How long a page gets to take back a message after its last field was typed. */
export const SETTLE_MS = 1_000;

/**
 * Of the problems a page said at review, those it still says a moment later. Some forms check a
 * field late (an e-signature's "Full Name is required", shown since it was empty, went ~0.1 s
 * after the name was typed): read at once, it held a filled page. A message still there, a required
 * field still empty, and anything when the second look fails all still count.
 */
export async function stillShown(
  driver: Pick<FormDriver, "problems">,
  said: readonly string[],
  ms = SETTLE_MS,
): Promise<string[]> {
  if (!said.length) return [...said];
  await sleep(ms);
  const now = await driver.problems(true).catch(() => null);
  return now ? said.filter((p) => now.includes(p)) : [...said];
}

const SUBMITTED_CHECK_MS = 3_000;

export const CONFIRMATION =
  /thank you for (applying|your application)|\bsuccess\W+thank you\W+we(['’]ll| will) get back to you\b|thanks for applying|application (has been |was )?(succ?ess?full?y )?(submitted|received|sent)|\bapplied today\b|\b(succ?ess?full?y|already) applied (for|to)\b|vielen dank für (ihre|deine) bewerbung|bewerbung (wurde |ist )?(erfolgreich )?(eingegangen|gesendet|versendet|übermittelt|abgeschickt)/i;

export abstract class TrustedDriver implements FormDriver {
  protected constructor(
    protected readonly page: Page,
    /** Not fixed: a company's site may move the form into a new frame (after signing in). */
    protected frame: Frame,
  ) {}

  /** CSS selector of the outline target for a field (its container). */
  protected abstract boxFor(ref: string): string;

  /** The page and the form's frame (a generic driver works the same form after this one). */
  where(): { readonly page: Page; readonly frame: Frame } {
    return { page: this.page, frame: this.frame };
  }

  /** The form's trimmed HTML, these fields marked in order (Claude's closer read); null if unread. */
  formSnapshot(refs: readonly string[]): Promise<string | null> {
    return within(
      () => this.frame.evaluate(trimmedForm, refs, MAX_SNAPSHOT),
      READ_MS,
    ).catch(() => null);
  }

  /** Of fields Claude found that the reader didn't (its selectors): the ones really on the page,
   * each to the mark it's found by from now on. */
  liveRefs(refs: readonly string[]): Promise<Map<string, string>> {
    return within(() => checkControls(this.frame, refs), READ_MS).catch(
      () => new Map<string, string>(),
    );
  }

  /** What the tab shows now (JPEG, base64), for Claude's closer read you asked for; null if none. */
  pageShot(): Promise<string | null> {
    return within(
      async () =>
        (await this.page.screenshot({
          type: "jpeg",
          quality: 70,
          encoding: "base64",
        })) as string,
      READ_MS,
    ).catch(() => null);
  }

  async focusedOf(refs: readonly string[]): Promise<string | null> {
    const boxes = refs.map((ref) => [ref, this.boxFor(ref)] as const);
    return within(
      () =>
        this.frame.evaluate((pairs) => {
          const focused = document.activeElement;
          const clicked = (window as unknown as { acClicked?: Node | null }).acClicked;
          // What you clicked last first (a click on a list doesn't move focus), then focus.
          const candidates = [
            clicked ?? null,
            focused && focused !== document.body ? focused : null,
          ].filter((n): n is Node => n !== null);
          const holds = (selector: string, node: Node) => {
            try {
              return (() => { const light = [...document.querySelectorAll<Element>(selector)]; return light.length ? light : (((window as unknown as { __acDeepAll?: (s: string) => Element[] }).__acDeepAll?.(selector) ?? []) as Element[]); })().some((el) =>
                el.contains(node),
              );
            } catch {
              return false;
            }
          };
          for (const node of candidates) {
            // The field itself first, then the box around it.
            const found =
              pairs.find(([ref]) => holds(ref, node))?.[0] ??
              pairs.find(([, box]) => holds(box, node))?.[0];
            if (found) return found;
          }
          return null;
        }, boxes),
      READ_MS,
    ).catch(() => null);
  }

  /** The field's box on the page, as a selector (it contains the field's own input). */
  boxSelector(ref: string): string {
    return this.boxFor(ref);
  }

  /** Marks these fields' boxes as covered by this driver's plan (the generic reader skips them). */
  async markCovered(refs: readonly string[]): Promise<void> {
    await within(
      () =>
        this.frame.evaluate((boxes) => {
          for (const box of boxes) {
            let found: NodeListOf<Element>;
            try {
              found = document.querySelectorAll(box);
            } catch {
              continue;
            }
            for (const el of found) el.setAttribute("data-ac-site", "1");
          }
        }, refs.map((ref) => this.boxFor(ref))),
      READ_MS,
    ).catch(() => undefined);
  }

  abstract fill(
    entry: PlanEntry,
    value: string | readonly string[] | null,
    resume?: ResumeFile,
  ): Promise<FillOutcome>;

  abstract readBack(entry: PlanEntry): Promise<string>;

  /** Validation-message selectors for this system. */
  protected abstract readonly errorSelector: string;

  /** When set, the outline goes on the field's nearest matching wrapper instead of the field. */
  protected readonly boxClosest: string | null = null;

  /** Set by the run: this site's saved steps and Claude, for fields filled no other way. */
  help: SiteHelp | null = null;

  /** A field fill() couldn't set: this site's saved steps, then Claude's; null if neither ran. */
  async rescue(
    entry: PlanEntry,
    value: string | readonly string[] | null,
    failure: string,
  ): Promise<FillOutcome | null> {
    const wanted = (Array.isArray(value) ? value : [value])
      .filter(Boolean)
      .join(", ");
    if (!this.help || !wanted || entry.type === "file") return null;
    const target = {
      page: this.page,
      frame: this.frame,
      selector: this.boxFor(entry.ref),
      readBack: () => this.readBack(entry),
    };
    return rescueField(target, this.help, entry, wanted, failure);
  }

  /** "Let Claude do it": Claude works the field on the page (screenshots and the field's outline). */
  operate(
    entry: PlanEntry,
    value: string | readonly string[] | null,
    failure: string,
    api: OperateApi,
    stopped: () => boolean,
  ): Promise<FillOutcome> {
    // No answer of yours: Claude picks what fits you from your saved answers.
    const wanted = (Array.isArray(value) ? value : [value])
      .filter(Boolean)
      .join(", ");
    if (entry.type === "file")
      return Promise.resolve({ ok: false, reason: "Attach the file yourself" });
    const target = {
      page: this.page,
      frame: this.frame,
      selector: this.boxFor(entry.ref),
      readBack: () => this.readBack(entry),
    };
    return operateField(target, entry, wanted, failure, api, {
      help: this.help,
      stopped,
    });
  }

  /** Outlines the field being worked on and shows a small badge on the page. */
  async highlight(ref: string | null, badge: string): Promise<void> {
    // A frame that's gone (the page moved on) throws at once, not in the promise.
    await within(
      () =>
        this.frame.evaluate(
        (selector, closest, text) => {
          for (const el of document.querySelectorAll(".ac-current"))
            el.classList.remove("ac-current");
          // The last thing you clicked on the page ("Fix a field" → the field I'm on).
          const w = window as unknown as { acClicked?: EventTarget | null; acWatch?: boolean };
          if (!w.acWatch) {
            w.acWatch = true;
            document.addEventListener(
              "pointerdown",
              (event) => {
                w.acClicked = event.target;
              },
              true,
            );
          }
          if (!document.getElementById("ac-style")) {
            const style = document.createElement("style");
            style.id = "ac-style";
            style.textContent =
              ".ac-current{outline:3px solid #2f6fde!important;outline-offset:3px;border-radius:4px}" +
              "#ac-badge{position:fixed;right:12px;bottom:12px;z-index:2147483647;background:#1b1f24;color:#fff;" +
              "font:13px/1.4 system-ui,sans-serif;padding:6px 10px;border-radius:8px;box-shadow:0 2px 8px #0004}";
            document.head.append(style);
          }
          let badgeEl = document.getElementById("ac-badge");
          if (!badgeEl) {
            badgeEl = document.createElement("div");
            badgeEl.id = "ac-badge";
            document.body.append(badgeEl);
          }
          badgeEl.textContent = text;
          if (!selector) return;
          const field = (document.querySelector(selector) ?? (window as unknown as { __acDeep?: (s: string) => Element | null }).__acDeep?.(selector) ?? null);
          const box = (closest ? field?.closest(closest) : null) ?? field;
          box?.classList.add("ac-current");
          box?.scrollIntoView({ block: "center" });
        },
        ref ? this.boxFor(ref) : null,
        this.boxClosest,
        badge,
      ),
      READ_MS,
    ).catch(() => {});
  }

  /**
   * Clears the field and inserts the text in one event, then reads it back. A text longer than
   * the field takes (its maxlength) is first shortened at a sentence or word, not cut mid-word.
   */
  protected async typeText(
    element: ElementHandle,
    text: string,
    compareDigits: boolean,
  ): Promise<FillOutcome> {
    const max = compareDigits
      ? -1
      : await element
          .evaluate((el) => (el as HTMLInputElement).maxLength ?? -1)
          .catch(() => -1);
    const value = typeof max === "number" && max > 0 ? fitToLength(text, max) : text;
    await element.click();
    await this.page.keyboard.down("Control");
    await this.page.keyboard.press("a");
    await this.page.keyboard.up("Control");
    await this.page.keyboard.press("Backspace");
    await this.page.keyboard.sendCharacter(value);
    await sleep(150);
    const got = await element.evaluate(
      (el) => (el as HTMLInputElement).value ?? "",
    );
    if (!compareDigits && got !== value && keptNumber(got, value))
      return {
        ok: true,
        result: `filled (the field takes numbers only: ${got})`,
      };
    const ok = compareDigits ? sameNumber(got, value) : got === value;
    if (ok && value !== text)
      return {
        ok: true,
        result: `filled, shortened to the field's ${max}-character limit (check it reads well)`,
      };
    return ok
      ? { ok: true, result: "filled" }
      : {
          ok: false,
          reason: `Value didn't stick (page shows "${got.slice(0, 40)}")`,
        };
  }

  /** Sets a file input through the page's DataTransfer API (file paths aren't available to extensions). */
  protected async attachFile(
    selector: string,
    resume: ResumeFile,
  ): Promise<FillOutcome> {
    const upload = watchUpload(this.page, resume.name);
    const attached = await this.frame.evaluate(
      (sel, base64, name) => {
        const input = (document.querySelector<HTMLInputElement>(sel) ?? ((window as unknown as { __acDeep?: (s: string) => Element | null }).__acDeep?.(sel) as HTMLInputElement | null | undefined) ?? null);
        if (!input) return null;
        const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(
          new File([bytes], name, { type: "application/pdf" }),
        );
        input.files = transfer.files;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return input.files?.[0]?.name ?? "";
      },
      selector,
      resume.base64,
      resume.name,
    ).catch((error: unknown) => {
      upload.stop();
      throw error;
    });
    if (attached === null) upload.stop();
    if (attached === null)
      return {
        ok: false,
        reason: "Resume field not found; attach it yourself",
      };
    // The site sends the file to its own upload address at once: when that refused it (a 401
    // in an application dialog), the file isn't in, whatever the box shows.
    const refused = await upload.refused();
    if (refused) {
      (this.refusedUploads ??= new Set()).add(selector);
      return {
        ok: false,
        reason: `The site refused the resume's upload (${refused}); attach it yourself`,
      };
    }
    this.refusedUploads?.delete(selector);
    // The site asks about its privacy statement before it takes the file (Eightfold).
    const agreed = await this.frame.evaluate(readUploadConsent).catch(() => null);
    if (typeof agreed === "string" && agreed) {
      await this.frame.click("[data-ac-consent]").catch(() => undefined);
      return { ok: true, result: `attached ${resume.name}, and "${agreed}" to the site's privacy statement` };
    }
    return { ok: true, result: `attached ${resume.name}` };
  }

  /** Uploads whose file the site refused in this run: their box may still show the file's name. */
  protected refusedUploads?: Set<string>;

  async clearFile(ref: string): Promise<boolean> {
    return within(
      () =>
        this.frame.evaluate((sel) => {
          const input = (document.querySelector<HTMLInputElement>(sel) ??
            (
              window as unknown as {
                __acDeep?: (s: string) => Element | null;
              }
            ).__acDeep?.(sel) ??
            null) as HTMLInputElement | null;
          if (!input || input.type !== "file") return false;
          input.value = "";
          input.files = new DataTransfer().files;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
          return true;
        }, this.boxFor(ref)),
      READ_MS,
    ).catch(() => false);
  }

  async problems(again = false): Promise<string[]> {
    // A frame that's gone (the page moved on) throws at once: none to report.
    return within(
      () =>
        this.frame.evaluate((errorSelector, again) => {
        // Hidden messages don't count (iCIMS always carries a hidden "Please Enable Cookies").
        // Status announcements in alert regions (Oracle: "You're all set, Bharghav!", "Saved",
        // "The form Address form loaded", "apply-flow.a11y.dependency-fields-loading") aren't
        // problems; anything with an error word still is.
        const ERROR_WORDS =
          /required|invalid|error|must|please|enter|select|missing|incorrect|failed|not valid|too (long|short)/i;
        const NOT_A_PROBLEM =
          /^[\w-]+(\.[\w-]+){2,}$|^(saved|loading\b.*|.*\bloaded|.*\bsuccessfully\b.*|you['’]?re all set\b.*|welcome\b.*|thank you\b.*)$/i;
        // A router announcing the page it moved to (Next.js, Gatsby: a 1px alert region that
        // holds the new page's title, else its heading, else its address) isn't the page refusing
        // anything: it held a filled form at review as "The page says: Apply - <job>".
        const squash = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
        const pageNames = new Set(
          [document.title, document.querySelector("h1")?.textContent, location.pathname, location.pathname + location.search]
            .map(squash)
            .filter(Boolean),
        );
        const announcesPage = (el: Element) =>
          !!el.closest("#__next-route-announcer__, next-route-announcer, #gatsby-announcer") ||
          pageNames.has(squash(el.textContent).replace(/^navigated to /i, ""));
        // A screen-reader-only alert box (clipped to a pixel: no one sees it) that still says what
        // it said at an earlier read is an old announcement the site never clears (a resume
        // import's "X is required", kept on every later step of a one-page wizard), not the page
        // refusing anything now. Its first reading counts as before, and so does anything new it says.
        const onlyForScreenReaders = (el: Element) => {
          for (let at: Element | null = el; at && at !== document.body; at = at.parentElement) {
            const s = getComputedStyle(at);
            if (s.position !== "absolute" && s.position !== "fixed") continue;
            const clip = (s.clip ?? "").startsWith("rect") ? (s.clip.match(/-?[\d.]+/g) ?? []).map(Number) : [];
            if (
              (parseFloat(s.width) <= 1 && parseFloat(s.height) <= 1) ||
              (clip.length === 4 && clip.every((n) => n <= 1)) ||
              /^inset\(\s*50%/.test(s.clipPath ?? "")
            )
              return true;
          }
          // Hidden some other way (moved off the page): its class names it as screen-reader text
          // ("screenReaderVisibility" beside the visible, hidden "(!) This field is required").
          if (
            el.closest(
              "[class*='sr-only' i], [class*='screenreader' i], [class*='screen-reader' i], [class*='visually-hidden' i], [class*='visuallyhidden' i], [class*='hidden--visually' i]",
            )
          )
            return true;
          return false;
        };
        const memory = window as unknown as { __acHeardAnnouncements?: string[] };
        const heard = (memory.__acHeardAnnouncements ??= []);
        const oldAnnouncement = (el: Element) => {
          const text = squash(el.textContent);
          if (!text || !onlyForScreenReaders(el)) return false;
          if (again) return false;
          if (heard.includes(text)) return true;
          heard.push(text);
          return false;
        };
        // An offer to fill the form from the resume that failed (Oracle, when an earlier try's
        // files are still on the draft): only an offer, as long as the resume itself is attached.
        const failedImport = (el: Element) => {
          const text = squash(el.textContent);
          return (
            /^we couldn['’]?t import your (profile|resume|cv)\b/i.test(text) &&
            !/required|invalid/i.test(text) &&
            [...document.querySelectorAll("button, span, div, p, li")].some(
              (at) =>
                !at.childElementCount &&
                !at.closest("a[href]") &&
                /\.(pdf|docx?)$/i.test(squash(at.textContent)) &&
                at.checkVisibility({ visibilityProperty: true }),
            )
          );
        };
        const errors = [...document.querySelectorAll(errorSelector)]
          .filter((el) => el.checkVisibility({ visibilityProperty: true }))
          .filter((el) => !announcesPage(el))
          .filter((el) => !failedImport(el))
          .filter((el) => !oldAnnouncement(el))
          .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim())
          .filter(
            (text) =>
              text && !(NOT_A_PROBLEM.test(text) && !ERROR_WORDS.test(text)),
          );
        // Only a visible challenge counts; forms often carry an invisible reCAPTCHA badge.
        const challenge = [
          ...document.querySelectorAll<HTMLIFrameElement>(
            'iframe[src*="bframe"], iframe[src*="hcaptcha"][src*="challenge"]',
          ),
        ].some(
          (frame) =>
            frame.offsetWidth > 100 &&
            frame.offsetHeight > 100 &&
            frame.checkVisibility({
              visibilityProperty: true,
              opacityProperty: true,
            }),
        );
        // Required fields still empty, whether or not the plan knew them (one that appeared
        // late). Comboboxes are left out: their typing box is empty even with a pick shown.
        const shown = (el: HTMLElement) =>
          el.offsetWidth > 1 &&
          el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
        const labelOf = (el: HTMLElement) =>
          (
            (el.id &&
              document.querySelector(`label[for="${CSS.escape(el.id)}"]`)
                ?.textContent) ||
            el.getAttribute("aria-label") ||
            el.closest("label")?.textContent ||
            (el.getAttribute("aria-labelledby") ?? "")
              .split(/\s+/)
              .map((id) => (id && document.getElementById(id)?.textContent) || "")
              .join(" ") ||
            el.getAttribute("placeholder") ||
            ""
          )
            .replace(/[*\s]+/g, " ")
            .trim()
            .slice(0, 80);
        // A search box whose picks show beside it (Workday's multiselect: pills plus
        // "1 item selected, India (+91)" in its aria hint) is filled though its value is "".
        const pickShown = (el: HTMLElement) =>
          !!el
            .closest("[data-automation-id='multiSelectContainer']")
            ?.querySelector("[data-automation-id='selectedItem']") ||
          (el.getAttribute("aria-describedby") ?? "")
            .split(/\s+/)
            .some((id) =>
              /\b[1-9]\d* items? selected\b/i.test(
                (id && document.getElementById(id)?.textContent) || "",
              ),
            );
        // A form of its own that nothing was put in while the application's fields are filled
        // elsewhere (a newsletter sign-up in the footer): not this application's. The form whose
        // button sends the page always is.
        const holdsValue = (f: Element) => {
          const i = f as HTMLInputElement;
          if (i.type === "checkbox" || i.type === "radio") return i.checked;
          if (i.type === "file") return !!i.files?.length;
          return !["hidden", "submit", "button", "reset", "image"].includes(i.type) && !!i.value?.trim();
        };
        const otherForm = (el: HTMLInputElement) => {
          const form = el.form;
          if (!form) return false;
          const send = document.querySelector<HTMLButtonElement>("[data-ac-send]");
          if (send && (form.contains(send) || send.form === form)) return false;
          if ([...form.elements].some(holdsValue)) return false;
          return [...document.querySelectorAll<HTMLInputElement>("input, select, textarea")].some(
            (f) => f.form !== form && holdsValue(f),
          );
        };
        const radios = new Set<string>();
        const empty: string[] = [];
        for (const el of document.querySelectorAll<
          HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
        >(
          ':is(input, select, textarea):is([required], [aria-required="true"])',
        )) {
          const input = el as HTMLInputElement;
          if (
            el.disabled ||
            ["hidden", "file", "submit", "button"].includes(input.type) ||
            el.getAttribute("role") === "combobox" ||
            el.hasAttribute("aria-autocomplete") ||
            !shown(el) ||
            pickShown(el)
          )
            continue;
          if (otherForm(input)) continue;
          if (input.type === "radio") {
            if (radios.has(input.name)) continue;
            radios.add(input.name);
            if (
              document.querySelector(
                `input[type="radio"][name="${CSS.escape(input.name)}"]:checked`,
              )
            )
              continue;
          } else if (input.type === "checkbox") {
            // "Select all that apply": each box says it's required, one ticked is enough.
            const group = input.name
              ? [...document.querySelectorAll<HTMLInputElement>(`input[type="checkbox"][name="${CSS.escape(input.name)}"]`)]
              : [input];
            if (group.some((box) => box.checked) || (group.length > 1 && group[0] !== input)) continue;
          } else if (el.value.trim()) continue;
          const label = labelOf(el);
          if (label) empty.push(`Required and still empty: ${label}`);
        }
        // Choices drawn as buttons only (Oracle's Yes / No), with no input to ask: the star is on
        // the question's label, by its class (requiredByClass in generic-page.ts).
        for (const group of document.querySelectorAll<HTMLElement>("[role='radiogroup']")) {
          const items = [...group.querySelectorAll("[role='radio']")];
          if (items.length < 2 || group.querySelector("input, select, textarea") || !shown(group)) continue;
          if (items.some((i) => i.getAttribute("aria-checked") === "true" || i.getAttribute("data-state") === "checked")) continue;
          let needed = group.getAttribute("aria-required") === "true";
          let box: HTMLElement | null = group.parentElement;
          for (let depth = 0; !needed && box && depth < 5; depth++, box = box?.parentElement ?? null) {
            if (box.querySelectorAll("input, select, textarea, [role='radiogroup']").length > 1) break;
            const label = box.querySelector("label, legend");
            if (!label) continue;
            needed = /required/i.test(label.className);
            break;
          }
          const label = needed ? labelOf(group as unknown as HTMLInputElement) : "";
          if (label) empty.push(`Required and still empty: ${label}`);
        }
        // An entry still closed that says it isn't complete: Oracle refuses Submit over it.
        for (const card of document.querySelectorAll<HTMLElement>("[data-profile-item-invalid='true']"))
          if (shown(card)) empty.push(`Required and still empty: a field of "${(card.getAttribute("aria-label") ?? "an entry").slice(0, 100)}"`);
        // A file the page refused right after it was attached (its message may be anywhere).
        const refused = [
          ...document.querySelectorAll<HTMLInputElement>(
            'input[type="file"][aria-invalid="true"]',
          ),
        ]
          .filter((el) => el.files?.length)
          .map((el) => `The page refused the file: ${labelOf(el) || "an upload"}`);
        const found = [...errors, ...refused, ...empty.slice(0, 8)];
        return challenge
          ? [...found, "CAPTCHA on the page: solve it there"]
          : found;
      }, this.errorSelector, again),
      READ_MS,
    ).catch((error: unknown) => {
      if (again) throw error;
      return [];
    });
  }

  /** Error-like words, invalid fields and headings the page shows that problems() doesn't read. */
  unseenErrors(): Promise<UnseenErrors> {
    return within(() => this.frame.evaluate(readUnseenErrors, this.errorSelector), READ_MS);
  }

  dom(): Promise<DomCapture> {
    return this.frame.evaluate(captureDom, MAX_DOM_CHARS);
  }

  async invalid(ref: string): Promise<string | null> {
    return within(
      () =>
        this.frame.evaluate((ref) => {
          const el = (document.querySelector(ref) ?? (window as unknown as { __acDeep?: (s: string) => Element | null }).__acDeep?.(ref) ?? null);
          if (el?.getAttribute("aria-invalid") !== "true") return null;
          // Its message: the elements it points to as its error or description.
          const said = ["aria-errormessage", "aria-describedby"]
            .flatMap((a) => (el.getAttribute(a) ?? "").split(/\s+/))
            .map((id) => (id ? document.getElementById(id) : null))
            .filter(
              (m): m is HTMLElement =>
                m !== null && m.checkVisibility({ visibilityProperty: true }),
            )
            .map((m) => (m.textContent ?? "").replace(/\s+/g, " ").trim())
            .concat(
              // Contact Form 7 says it beside the field; what it points to is hidden.
              [
                ...(el.parentElement?.querySelectorAll(".wpcf7-not-valid-tip") ?? []),
              ].map((m) => (m.textContent ?? "").replace(/\s+/g, " ").trim()),
            )
            .find(Boolean);
          return said
            ? `the page says "${said.slice(0, 150)}"`
            : "the page marks it invalid";
        }, ref),
      READ_MS,
    ).catch(() => null);
  }

  async submitted(): Promise<boolean> {
    for (const frame of this.page.frames()) {
      if (frame.detached) continue;
      const done = await within(
        () => frame.evaluate(
          (pattern) =>
            /\/confirmation\b/.test(location.pathname) ||
            // Oracle: its thank-you dialog, then your candidate profile.
            /\/CandidateExperience\/.*\/my-profile\b/.test(location.pathname) ||
            [
              ...document.querySelectorAll<HTMLElement>(
                "[class*='confirmed-submission' i], [class*='thank-you' i]",
              ),
            ].some((el) => el.offsetParent !== null) ||
            new RegExp(pattern, "i").test(document.body?.innerText ?? ""),
          CONFIRMATION.source,
        ),
        SUBMITTED_CHECK_MS,
      ).catch(() => false);
      if (done) return true;
    }
    return false;
  }
}
