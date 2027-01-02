/**
 * Autopilot's reading of a page on the way from a job's link to its form (AUTOPILOT_PLAN.md §C2):
 * is the posting closed, is the form here, is a sign-in in the way, which buttons look like
 * Apply. Plain code first; Claude only when this can't tell. Runs inside the page, so
 * `readNavPage` stays self-contained (its patterns are repeated below for tests and callers).
 */

export interface NavPage {
  readonly url: string;
  readonly title: string;
  /** What the page says that means the posting is closed, if anything. */
  readonly closed: string | null;
  /** The application form is here. */
  readonly form: boolean;
  /**
   * It reads as the form only through the posting's own boxes (send the job to someone, job
   * alerts): the application is behind its Apply.
   */
  readonly widgetsOnly?: boolean;
  /** Fields to fill on the page (a look run's emailed link may ask for only one). */
  readonly fields?: number;
  /** A sign-in or create-account wall is in the way. */
  readonly login: boolean;
  /** Elements worded like Apply (best first), by their mark. */
  readonly apply: readonly { readonly ref: string; readonly text: string }[];
  /** One line per clickable element: "e3 | button | Apply now | https://…". */
  readonly outline: string;
  /** The page's visible text, shortened. */
  readonly text: string;
  /** A short fingerprint of the page, to notice when a click changed nothing. */
  readonly fingerprint: string;
  /**
   * Application forms embedded from another site (Greenhouse's job_app frame on a company
   * page): their addresses, to open when nothing else leads to the form (the frame itself
   * can't be read from here).
   */
  readonly embeds: readonly string[];
}

/** Wording of a closed, expired or missing posting. */
export const CLOSED =
  /no longer (available|accepting|open|active|exists)|(job|position|posting|vacancy|role|requisition|opening) (has been|is|was) (closed|filled|removed|expired|deleted|unpublished)|(has|have) (expired|been filled)|not accepting (new )?applications|applications (are|have) closed|page (you are looking for )?(not found|doesn'?t exist|cannot be found)|job not found|(posting|job) (is )?(no longer|not) available|\b(404|410)\b.*(not found|gone)|this job is unavailable|(can'?t|cannot|unable to) view this (job|position|posting)|no (job |current )?(openings?|vacanc(y|ies)) found/i;

/**
 * A removed posting in a hosted careers page's own words ("Position not found..."), tried only
 * when CLOSED finds nothing.
 */
export const MISSING =
  /\b(position|posting|opening|vacancy|requisition) (was )?(not|could ?n[o']?t be|can ?n[o']?t be) found/i;

/**
 * The same in the page's own language: a careers site opened in another locale (Workday's
 * "/es/..." link) says its posting is gone in that language. Tried only when CLOSED and MISSING
 * find nothing.
 */
export const CLOSED_ELSEWHERE =
  /p[áa]gina[^.·!?]{0,40}?\b(no|não|non) (existe|esiste)|page[^.·!?]{0,40}?n['’]existe (pas|plus)|seite[^.·!?]{0,30}?existiert nicht|(oferta|vacante|puesto|empleo|vaga|offre|poste|stelle|stellenanzeige|posizione|annuncio)[^.·!?]{0,30}?(ya no est[áa]|não est[áa] mais|n['’]est plus|ist nicht mehr|non è più) (dispon|verf[üu]gbar)/i;

/**
 * A removed posting worded as the one you're looking for ("The job you are searching for is not
 * available.", a hosted careers platform's page for a posting taken down, at the posting's own
 * address). Tried only when CLOSED, MISSING and CLOSED_ELSEWHERE find nothing.
 */
export const SOUGHT_GONE =
  /\b(job|position|posting|opening|vacancy|requisition|role) (that )?you(['’]re| are) (searching|looking) for (is|was) (currently )?(unavailable|(not|no longer) (available|active|open))|\b(job|position|posting|opening|vacancy|requisition|role) (that )?you(['’]re| are) (searching|looking) for (does not|doesn['’]t|no longer) exists?\b/i;

/**
 * The posting's own address answering with the site's "not found" page in words CLOSED doesn't
 * spell ("The page you are looking for does not exist.", without the contraction CLOSED takes).
 * Tried only when CLOSED, MISSING, CLOSED_ELSEWHERE and SOUGHT_GONE find nothing.
 */
export const PAGE_GONE =
  /\bpage (that )?you(['’]re| are) (searching|looking) for (does not|no longer) exists?\b|\bpage (that )?you(['’]re| are) (searching|looking) for (could ?n[o']?t|can ?n[o']?t|can['’]t) be found\b/i;

/**
 * A posting that says it isn't taking applications for now ("This position is not currently
 * accepting applications.", a hosted careers site's page for a posting taken down), which CLOSED
 * spells only without "currently". Not a way of applying it refuses ("... by email", "... from
 * agencies"), nor "not yet". Tried only when every other closed wording finds nothing.
 */
export const NOT_ACCEPTING =
  /(?:\bnot|n't) (?:currently|presently|now) accepting (?:new |any |further |more )?(?:applications|applicants|candidates)\b(?! (?:from|via|through|by|over)\b)|\b(?:currently|presently) not accepting (?:new |any |further |more )?(?:applications|applicants|candidates)\b(?! (?:from|via|through|by|over)\b)/i;

/**
 * A stated application deadline with its date ("Apply By 18 December 2026", "Closing date:
 * 2026-12-18"). Read only when no closed wording was found and nothing looks like Apply.
 */
export const DEADLINE =
  /\b(?:apply (?:by|before|no later than)|closing date|closes on|applications? (?:close[sd]?|deadline|due)(?: on| by)?|(?:application|posting) end date|deadline (?:to|for) appl(?:y|ications?))\b[\s:–-]*(?:on\s+)?(\d{1,2}(?:st|nd|rd|th)?\s+[a-z]{3,9}\.?,?\s+\d{4}|[a-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}[/.]\d{1,2}[/.]\d{4})/i;

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const DAY_MS = 86_400_000;

/** The latest day (UTC midnight, ms) a written date can mean; null when it isn't one. */
function latestDay(date: string): number | null {
  const day = (y: number, m: number, d: number) =>
    m >= 1 && m <= 12 && d >= 1 && d <= 31 ? Date.UTC(y, m - 1, d) : null;
  const iso = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return day(+iso[1]!, +iso[2]!, +iso[3]!);
  const numeric = date.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/);
  if (numeric) {
    // 03/04/2026 is 3 April or 4 March: the later of the two, so it's past only if both are.
    const both = [day(+numeric[3]!, +numeric[2]!, +numeric[1]!), day(+numeric[3]!, +numeric[1]!, +numeric[2]!)];
    const valid = both.filter((d): d is number => d !== null);
    return valid.length ? Math.max(...valid) : null;
  }
  const word = date.toLowerCase().match(/[a-z]{3,}/)?.[0] ?? "";
  const month = MONTH_NAMES.findIndex((name) => name.startsWith(word)) + 1;
  const year = date.match(/\d{4}/)?.[0];
  const dayOf = date.replace(/\d{4}/, "").match(/\d{1,2}/)?.[0];
  return month && year && dayOf ? day(+year, month, +dayOf) : null;
}

/**
 * The page's own words of a deadline already past ("Apply By 18 December 2026"), or null. Two
 * days after the date, so the page's time zone can't make an open posting look past; any stated
 * deadline not yet past keeps it open.
 */
export function pastDeadline(text: string, now: Date = new Date()): string | null {
  let past: string | null = null;
  for (const match of text.matchAll(new RegExp(DEADLINE.source, "gi"))) {
    const last = latestDay(match[1]!.replace(/(\d)(st|nd|rd|th)/i, "$1"));
    if (last === null) continue;
    if (last + 2 * DAY_MS > now.getTime()) return null;
    past ??= match[0].replace(/\s+/g, " ").trim();
  }
  return past;
}

/** Worded like Apply. */
export const APPLY =
  /^(apply( now| today| here| online| manually| for (this|the) (job|position|role|opening))?|apply on (the )?(company|employer)('?s)? (site|website)|start (your |an )?application|i'?m interested|submit (your )?(cv|resume|interest))$/i;

/** A check for robots that usually clears by itself in a real browser (Workday's "Security Check"). */
export const SECURITY_CHECK =
  /^\W*(security check|just a moment|checking your browser|verify(ing)? (that )?you are (a )?human|attention required)/i;

/** Never clicked: someone else's apply flow, or anything that sends. For its words, and its link without the query. */
export const NEVER =
  /linkedin|indeed|easy apply|with (google|facebook|seek)|^save|share|submit application|send application|refer a friend/i;

/**
 * Which of `quotes` the page shows, anywhere in its text or inside its open shadow roots (web
 * components such as SmartRecruiters' spl-*, whose words body.innerText leaves out), and where.
 * Self-contained: runs inside the page.
 */
export function findQuotesOnPage(
  quotes: readonly string[],
): { quote: string; shadow: boolean; at: number }[] {
  const flat = (t: string | null | undefined) =>
    (t ?? "").replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
  const textOf = (el: Element) => (el as HTMLElement).innerText ?? el.textContent;
  const light = flat(`${document.title} · ${textOf(document.body ?? document.documentElement)}`);
  const shadowParts: string[] = [];
  const visit = (root: Document | ShadowRoot) => {
    for (const el of root.querySelectorAll("*")) {
      if (!el.shadowRoot) continue;
      for (const child of el.shadowRoot.children)
        if (!/^(script|style|template)$/i.test(child.tagName)) shadowParts.push(flat(textOf(child)));
      visit(el.shadowRoot);
    }
  };
  visit(document);
  const shadow = shadowParts.join(" · ");
  return quotes.flatMap((quote): { quote: string; shadow: boolean; at: number }[] => {
    const wanted = flat(quote);
    if (!wanted) return [];
    const at = light.indexOf(wanted);
    if (at >= 0) return [{ quote, shadow: false, at }];
    return shadow.includes(wanted) ? [{ quote, shadow: true, at: -1 }] : [];
  });
}

export function readNavPage(): NavPage {
  const CLOSED_IN =
    /no longer (available|accepting|open|active|exists)|(job|position|posting|vacancy|role|requisition|opening) (has been|is|was) (closed|filled|removed|expired|deleted|unpublished)|(has|have) (expired|been filled)|not accepting (new )?applications|applications (are|have) closed|page (you are looking for )?(not found|doesn'?t exist|cannot be found)|job not found|(posting|job) (is )?(no longer|not) available|\b(404|410)\b.*(not found|gone)|this job is unavailable|(can'?t|cannot|unable to) view this (job|position|posting)|no (job |current )?(openings?|vacanc(y|ies)) found/i;
  const MISSING_IN =
    /\b(position|posting|opening|vacancy|requisition) (was )?(not|could ?n[o']?t be|can ?n[o']?t be) found/i;
  const CLOSED_ELSEWHERE_IN =
    /p[áa]gina[^.·!?]{0,40}?\b(no|não|non) (existe|esiste)|page[^.·!?]{0,40}?n['’]existe (pas|plus)|seite[^.·!?]{0,30}?existiert nicht|(oferta|vacante|puesto|empleo|vaga|offre|poste|stelle|stellenanzeige|posizione|annuncio)[^.·!?]{0,30}?(ya no est[áa]|não est[áa] mais|n['’]est plus|ist nicht mehr|non è più) (dispon|verf[üu]gbar)/i;
  const SOUGHT_GONE_IN =
    /\b(job|position|posting|opening|vacancy|requisition|role) (that )?you(['’]re| are) (searching|looking) for (is|was) (currently )?(unavailable|(not|no longer) (available|active|open))|\b(job|position|posting|opening|vacancy|requisition|role) (that )?you(['’]re| are) (searching|looking) for (does not|doesn['’]t|no longer) exists?\b/i;
  const PAGE_GONE_IN =
    /\bpage (that )?you(['’]re| are) (searching|looking) for (does not|no longer) exists?\b|\bpage (that )?you(['’]re| are) (searching|looking) for (could ?n[o']?t|can ?n[o']?t|can['’]t) be found\b/i;
  const APPLY_IN =
    /^(apply( now| today| here| online| manually| for (this|the) (job|position|role|opening))?|apply on (the )?(company|employer)('?s)? (site|website)|start (your |an )?application|i'?m interested|submit (your )?(cv|resume|interest))$/i;
  const NEVER_IN =
    /linkedin|indeed|easy apply|with (google|facebook|seek)|^save|share|submit application|send application|refer a friend/i;
  const MAX_ELEMENTS = 120;
  const squash = (t: string | null | undefined) =>
    (t ?? "").replace(/\s+/g, " ").trim();
  const shown = (el: Element) => {
    const box = el.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && getComputedStyle(el).visibility !== "hidden";
  };

  const body = document.body;
  const text = squash(body?.innerText ?? body?.textContent).slice(0, 3_000);
  const headings = [...document.querySelectorAll("h1, h2, [role='alert']")]
    .map((h) => squash(h.textContent))
    .join(" · ");
  // Closed wording in the title, a heading or near the top: not a sentence deep in the text.
  const closedMatch = `${document.title} · ${headings} · ${text.slice(0, 1_200)}`.match(
    CLOSED_IN,
  );
  // Not known wording: a hosted careers page's own words for a removed posting, near the top too.
  const missingMatch = closedMatch
    ? null
    : `${document.title} · ${headings} · ${text.slice(0, 1_200)}`.match(MISSING_IN);
  // Neither: the same words in the page's own language (a careers site opened in another locale).
  const elsewhereMatch =
    closedMatch || missingMatch
      ? null
      : `${document.title} · ${headings} · ${text.slice(0, 1_200)}`.match(CLOSED_ELSEWHERE_IN);
  // None of those: the posting worded as the one you're looking for, gone (near the top too).
  const soughtMatch =
    closedMatch || missingMatch || elsewhereMatch
      ? null
      : `${document.title} · ${headings} · ${text.slice(0, 1_200)}`.match(SOUGHT_GONE_IN);
  // Still none: the site's own "not found" page at the posting's address (near the top too).
  const pageGoneMatch =
    closedMatch || missingMatch || elsewhereMatch || soughtMatch
      ? null
      : `${document.title} · ${headings} · ${text.slice(0, 1_200)}`.match(PAGE_GONE_IN);
  // Still none: the same wording with a typographic apostrophe ("You can’t view this job"),
  // which the patterns spell only as the straight one.
  const curlyMatch =
    closedMatch || missingMatch || elsewhereMatch || soughtMatch || pageGoneMatch
      ? null
      : [CLOSED_IN, MISSING_IN, CLOSED_ELSEWHERE_IN, SOUGHT_GONE_IN, PAGE_GONE_IN]
          .map((p) => `${document.title} · ${headings} · ${text.slice(0, 1_200)}`.replace(/[‘’]/g, "'").match(p))
          .find((m) => m) ?? null;
  const closed = curlyMatch
    ? curlyMatch[0]
    : closedMatch
    ? closedMatch[0]
    : missingMatch
      ? missingMatch[0]
      : elsewhereMatch
        ? elsewhereMatch[0]
        : soughtMatch
          ? soughtMatch[0]
          : pageGoneMatch
            ? pageGoneMatch[0]
            : null;
  // Nothing at all: a posting not taking applications for now, worded with "currently" (near the top too).
  const NOT_ACCEPTING_IN =
    /(?:\bnot|n't) (?:currently|presently|now) accepting (?:new |any |further |more )?(?:applications|applicants|candidates)\b(?! (?:from|via|through|by|over)\b)|\b(?:currently|presently) not accepting (?:new |any |further |more )?(?:applications|applicants|candidates)\b(?! (?:from|via|through|by|over)\b)/i;
  const notAcceptingMatch = closed
    ? null
    : `${document.title} · ${headings} · ${text.slice(0, 1_200)}`.replace(/[‘’]/g, "'").match(NOT_ACCEPTING_IN);

  const inputs = [
    ...document.querySelectorAll<HTMLInputElement>("input, select, textarea"),
  ].filter(
    (i) =>
      !/^(hidden|submit|button|search|reset|image)$/i.test(i.type) &&
      !i.closest("header, nav, footer") &&
      (shown(i) || i.type === "file"),
  );
  const email = inputs.some(
    (i) => i.type === "email" || /e-?mail/i.test(`${i.name} ${i.id} ${i.getAttribute("autocomplete") ?? ""}`),
  );
  const file = inputs.some((i) => i.type === "file");
  const password = inputs.some((i) => i.type === "password");
  const signIn = /sign in|log ?in|create (an )?account|forgot (your )?password/i.test(
    `${headings} ${text.slice(0, 1_500)}`,
  );
  const login = password && signIn && !file;
  const named = inputs.some((i) =>
    /name/i.test(`${i.name} ${i.id} ${i.getAttribute("autocomplete") ?? ""}`),
  );
  // An email box alone is a job alert (Danaher's page), not the application: that asks for
  // your name or a resume too.
  // Workday names its steps; past "Create Account/Sign In", every one of them is the form.
  const step = squash(
    document.querySelector(
      "[data-automation-id='progressBarActiveStep']",
    )?.textContent,
  );
  const workdayForm = step !== "" && !password && !/sign ?in|account/i.test(step);
  const form =
    workdayForm || (!login && inputs.length >= 3 && (file || (email && named)));
  // A posting's box that emails the job to someone ("Your name", "Recipient Email") or signs you up
  // for alerts is no application: with only its fields, the form still lies behind Apply.
  const WIDGET_IN = /recipient|friend|colleague|e-?mail[-_ ]?(this[-_ ]?)?job|job[-_ ]?alert|notif(y|ied)[-_ ]?e-?mail/i;
  const about = (i: HTMLInputElement) =>
    `${i.name} ${i.id} ${i.getAttribute("aria-label") ?? ""} ${[...(i.labels ?? [])].map((l) => l.textContent).join(" ")}`;
  // Only each box's own fields: never a whole form for one of its checkboxes ("Send me job alerts").
  const own = inputs.filter((i) => !WIDGET_IN.test(about(i)));
  const widgetsOnly =
    form &&
    !workdayForm &&
    !file &&
    !(
      own.some((i) => i.type === "email" || /e-?mail/i.test(`${i.name} ${i.id} ${i.getAttribute("autocomplete") ?? ""}`)) &&
      own.some((i) => /name/i.test(`${i.name} ${i.id} ${i.getAttribute("autocomplete") ?? ""}`))
    );

  const clickables = [
    ...document.querySelectorAll<HTMLElement>(
      "a[href], button, [role='button'], [role='link'], input[type='submit'], input[type='button']",
    ),
  ].filter(shown);
  // Fresh marks each read: a page that redrew keeps no stale ones.
  for (const old of document.querySelectorAll("[data-ac-nav]"))
    old.removeAttribute("data-ac-nav");
  const lines: string[] = [];
  const apply: { ref: string; text: string; score: number }[] = [];
  clickables.slice(0, MAX_ELEMENTS).forEach((el, index) => {
    const ref = `e${index + 1}`;
    el.setAttribute("data-ac-nav", ref);
    const label = squash(
      el.innerText || el.textContent || el.getAttribute("aria-label") || (el as HTMLInputElement).value || el.title,
    ).slice(0, 80);
    const href = (el as HTMLAnchorElement).href ?? "";
    const role =
      el.getAttribute("role") ?? (el.tagName === "A" ? "link" : "button");
    lines.push(`${ref} | ${role} | ${label}${href ? ` | ${href.slice(0, 120)}` : ""}`);
    // Not its query: "?utm_source=indeed" only says where you came from (Microsoft).
    if (APPLY_IN.test(label) && !NEVER_IN.test(`${label} ${href.split(/[?#]/)[0]}`))
      apply.push({
        ref,
        text: label,
        // A button beats a link; one in the page's main part beats one in its header.
        score: (el.tagName === "A" ? 0 : 1) + (el.closest("header, nav") ? 0 : 2),
      });
  });
  apply.sort((a, b) => b.score - a.score);

  return {
    url: location.href,
    title: document.title.slice(0, 200),
    closed: closed ?? notAcceptingMatch?.[0] ?? null,
    form,
    widgetsOnly,
    fields: inputs.length,
    login,
    apply: apply.map(({ ref, text: t }) => ({ ref, text: t })),
    outline: lines.join("\n").slice(0, 12_000),
    text,
    fingerprint: `${location.href}|${inputs.length}|${text.length}|${text.slice(0, 200)}`,
    embeds: [...document.querySelectorAll<HTMLIFrameElement>("iframe[src]")]
      .map((f) => f.src)
      .filter((src) =>
        /greenhouse\.io\/embed\/job_app|jobs\.lever\.co\/[^?#]+\/apply|jobs\.ashbyhq\.com\/[^?#]+\/(application|embed)|myworkdayjobs\.com\/.*\/apply/i.test(
          src,
        ),
      )
      .slice(0, 3),
  };
}
