/**
 * Read inside the page (self-contained: no imports reach it). What each function finds is
 * marked with an attribute, so the real, trusted click and typing happen from outside.
 */

export interface Wall {
  /** What stands between you and the form; null when nothing does. */
  readonly kind: "signup" | "signin" | "email" | "code" | "method" | "country" | null;
  /** A code was sent to your phone, not your email. */
  readonly sms: boolean;
  /** A captcha is showing and isn't solved. */
  readonly captcha: boolean;
  /** The page says it emailed you to confirm the account. */
  readonly verify: boolean;
  /** Workday's "Create Account/Sign In" step is still on, whatever it shows between two pages. */
  readonly signingIn: boolean;
  readonly toSignin: boolean;
  readonly toSignup: boolean;
  /** A sign-in's "Forgot your password?". */
  readonly toReset: boolean;
  readonly submit: boolean;
  /** One box per digit. */
  readonly codeBoxes: number;
  /** Errors showing on the page. */
  readonly message: string;
  readonly fingerprint: string;
}

/** Marks: data-ac-wall = email | password | terms | code | submit | to-signin | to-signup | to-reset; on a sign-up that asks for more also email-again | first-name | last-name | country | dial | phone | choice | agreement. `method`: only ways to sign in, its email one marked submit. `country`: a window that asks only where you live before the sign-up (Microsoft), with the privacy choices that brings up (choice). */
export function readWall(): Wall {
  const MARK = "data-ac-wall";
  const squash = (t: string | null | undefined) =>
    (t ?? "").replace(/\s+/g, " ").trim();
  const shown = (el: Element) => {
    const box = el.getBoundingClientRect();
    return (
      box.width > 1 &&
      box.height > 1 &&
      getComputedStyle(el).visibility !== "hidden"
    );
  };
  for (const old of document.querySelectorAll(`[${MARK}]`))
    old.removeAttribute(MARK);
  const mark = (el: Element | undefined, as: string): boolean => {
    el?.setAttribute(MARK, as);
    return el !== undefined;
  };
  const labelOf = (el: HTMLInputElement) =>
    squash(
      [
        ...[...(el.labels ?? [])].map((l) => l.textContent),
        el.getAttribute("aria-label"),
        ...(el.getAttribute("aria-labelledby") ?? "")
          .split(/\s+/)
          .map((id) => (id ? document.getElementById(id)?.textContent : "")),
        el.placeholder,
        el.name,
        el.id,
        el.autocomplete,
      ].join(" "),
    );
  const text = squash(document.body?.innerText ?? document.body?.textContent);
  const all = [...document.querySelectorAll<HTMLInputElement>("input")].filter(
    (i) =>
      !i.disabled &&
      !/^(hidden|submit|button|reset|image|search)$/.test(i.type) &&
      !i.closest("header, footer, nav"),
  );
  const typed = all.filter(
    (i) => shown(i) && !/^(checkbox|radio|file)$/.test(i.type),
  );
  const passwords = typed.filter((i) => i.type === "password");
  const email = typed.find(
    (i) =>
      i.type === "email" || /e-?mail|user ?name|login/i.test(labelOf(i)),
  );

  const NOT_A_CODE =
    /post(al)?|zip|country|area|phone|mobile|dial|promo|referral|discount|coupon|employee/i;
  // "one-time-code" on a name, address or phone box only keeps autofill out (Eightfold, as in
  // generic-page.ts): read as a code, the run waited for an email that never came.
  const DETAIL = /\b(name|surname|address|street|city|town|state|province|county|region|postal|zip|phone|mobile|telephone|e-?mail)\b/i;
  const autofillOnly = (i: HTMLInputElement): boolean => {
    const label = labelOf(i).replace(/one-time-code|(post(al)?|zip|area|country|phone|dial(ling)?)[\s_-]?code/gi, "");
    return i.maxLength !== 1 && DETAIL.test(labelOf(i)) && !/code|pass|\bpin\b|\botp\b|verif|one.?time/i.test(label);
  };
  const oneTime = typed.filter(
    (i) =>
      i.type !== "password" && !autofillOnly(i) &&
      (i.autocomplete === "one-time-code" ||
        (/(verification|security|confirmation|one.?time|access|login).{0,12}(code|pass)|passcode|\botp\b|code digit|^(enter )?(the |your )?code\b/i.test(
          labelOf(i),
        ) &&
          !NOT_A_CODE.test(labelOf(i)))),
  );
  const digits = typed.filter((i) => i.maxLength === 1);
  const codes =
    digits.length >= 4 && /\bcode\b|\botp\b/i.test(text) ? digits : oneTime;

  const buttons = [
    ...document.querySelectorAll<HTMLElement>(
      "button, [role='button'], input[type='submit'], input[type='button'], a[href], [role='link'], [role='tab']",
    ),
  ].filter(shown);
  const wordsOf = (b: HTMLElement) =>
    squash(
      b.innerText ||
        b.textContent ||
        b.getAttribute("aria-label") ||
        (b as HTMLInputElement).value,
    );
  /** The last one worded so (a form's own button comes after its header's), real buttons first. */
  const find = (pattern: RegExp): HTMLElement | undefined => {
    const hits = buttons.filter((b) => pattern.test(wordsOf(b)));
    const own = hits.filter((b) => !b.closest("header, nav, footer"));
    const real = own.filter((b) => !/^A$/.test(b.tagName));
    return (
      real[real.length - 1] ?? own[own.length - 1] ?? hits[hits.length - 1]
    );
  };
  const SIGN_IN = /^(sign|log) ?in( (here|now|to .*))?$|^already have an account\??( (sign|log) ?in)?$/i;
  const SIGN_UP =
    /^(create (an |my |your |new )*(candidate )?(account|profile)|sign ?up( now)?|register( now)?|new user\??|don['’]t have an account( yet)?\??)$/i;
  const ONWARD =
    /^(next|continue|verify( code| email)?|confirm|submit( code| application)?|proceed|(re)?set (my |your |a )?(new )?password|(change|update|save) (my |your )?(new )?password|send( (a |the )?(reset )?(link|e-?mail))?)$/i;
  const FORGOT = /^(forgot|reset) (your |my )?password\??$|^forgotten (your )?password\??$/i;
  const signIn = find(SIGN_IN);
  const signUp = find(SIGN_UP);
  const onward = find(ONWARD);
  // Workday's first choice: Apple, Google, LinkedIn or email, with no box to type in yet.
  const byEmail = typed.length
    ? undefined
    : buttons.find(
        (b) =>
          !b.closest("header, nav, footer") &&
          /^(sign|log) ?in with (your )?e-?mail( address)?$/i.test(wordsOf(b)),
      );

  // An application form that also makes an account (Avature) asks for much more than a sign-up:
  // it's filled as the form it is, its password too (form-password.ts).
  const application = passwords.length >= 2 && typed.length - passwords.length > 10;

  let kind: Wall["kind"] = null;
  let submit = false;
  if (codes.length) {
    kind = "code";
    for (const box of codes) mark(box, "code");
    submit = mark(onward ?? signIn, "submit");
  } else if (application) {
    kind = null;
  } else if (passwords.length >= 2 || (passwords.length === 1 && signUp && !signIn && !find(FORGOT))) {
    kind = "signup";
    submit = mark(signUp ?? onward, "submit");
    if (signIn) mark(signIn, "to-signin");
  } else if (passwords.length === 1) {
    kind = "signin";
    submit = mark(signIn ?? onward, "submit");
    if (signUp) mark(signUp, "to-signup");
    mark(find(FORGOT), "to-reset");
  } else if (
    email &&
    typed.length === 1 &&
    onward &&
    !all.some((i) => i.type === "file") &&
    !/job alerts?|newsletter|subscribe|talent (community|network)/i.test(text.slice(0, 1_500))
  ) {
    kind = "email";
    submit = mark(onward, "submit");
  } else if (byEmail) {
    kind = "method";
    submit = mark(byEmail, "submit");
  } else {
    // Looked at by itself: the job's page behind it has search boxes of its own.
    const ask = [...document.querySelectorAll<HTMLElement>("[role='dialog']")].find((d) => {
      const boxes = typed.filter((i) => d.contains(i));
      return shown(d) && boxes.length === 1 && boxes[0]?.getAttribute("role") === "combobox" && /country/i.test(labelOf(boxes[0])) && /sign.?up|account/i.test(d.textContent ?? "");
    });
    const go = ask && buttons.find((b) => ask.contains(b) && ONWARD.test(wordsOf(b)));
    if (ask && go) {
      kind = "country";
      mark(typed.find((i) => ask.contains(i)), "country");
      submit = mark(go, "submit");
      // May recruiters see your profile, or your data be used for it: yes (your call, 2027-01-02).
      // Another question stays unanswered, and the site's refusal holds it.
      for (const group of ask.querySelectorAll("[role='radiogroup']")) {
        const radios = [...group.querySelectorAll<HTMLInputElement>("input[type='radio']")];
        const yes = radios.find((r) => /^yes\b.*\b(recruit|profile|privacy|personal (data|information))/i.test(labelOf(r)));
        if (yes && !radios.some((r) => r.checked)) mark(yes, "choice");
      }
    }
  }
  if (kind === "signup") {
    const empty = (i: HTMLInputElement) => i !== email && i.type !== "password" && i.value === "";
    const field = (pattern: RegExp, never = /^$/) => typed.find((i) => empty(i) && pattern.test(labelOf(i)) && !never.test(labelOf(i)));
    mark(typed.find((i) => i !== email && i.type !== "password" && /(re-?type|re-?enter|confirm|repeat|verify).{0,20}e-?mail|e-?mail.{0,12}(again|confirm)/i.test(labelOf(i))), "email-again");
    mark(field(/\b(first|given)[ _-]?name/i, /preferred/i), "first-name");
    mark(field(/\b(last|family)[ _-]?name|\bsurname/i), "last-name");
    const required = (i: HTMLInputElement) => i.required || i.getAttribute("aria-required") === "true" || i.getAttribute("aria-invalid") === "true";
    const phone = field(/phone|mobile/i, /\b(ext|extension|type)\b/i);
    if (phone && required(phone)) mark(phone, "phone");
    for (const list of [...document.querySelectorAll("select")].filter((s) => shown(s) && !s.disabled && s.selectedIndex <= 0)) {
      const options = [...list.options];
      if (options.filter((o) => /\+\s?\d/.test(o.text)).length > options.length / 2) mark(list, "dial");
      else if (/country|residence/i.test(labelOf(list as unknown as HTMLInputElement))) mark(list, "country");
    }
    // Who may see your profile: every recruiter there (your call, 2027-01-02).
    const radios = [...document.querySelectorAll<HTMLInputElement>("input[type='radio']")].filter((r) => !r.disabled && shown(r));
    const all = radios.find((r) => /\b(any|all|every)\b.{0,40}\brecruit/i.test(labelOf(r)));
    if (all && !radios.some((r) => r.name === all.name && r.checked)) mark(all, "choice");
    // A privacy statement to be opened and accepted in a window of its own; its id is kept once it is.
    const accepted = [...document.querySelectorAll<HTMLInputElement>("input[type='hidden']")].some((i) => /dpcs/i.test(i.name) && i.value !== "");
    if (!accepted)
      mark([...document.querySelectorAll<HTMLElement>("[aria-haspopup='dialog']")].find((e) => shown(e) && /\b(accept|agree|acknowledge)\b.{0,60}\b(privacy|terms)\b/i.test(`${e.getAttribute("aria-label") ?? ""} ${wordsOf(e)}`)), "agreement");
  }
  if (kind && kind !== "code") {
    if (email && kind !== "country") mark(email, "email");
    for (const box of passwords) mark(box, "password");
    // Agreed to only what the site needs: never marketing or job alerts.
    for (const box of all.filter((i) => i.type === "checkbox" && !i.checked)) {
      const label = squash(
        `${labelOf(box)} ${box.closest("label, div")?.textContent ?? ""}`,
      ).slice(0, 600);
      if (
        /market|newsletter|job alerts?|promot|offers|sms|text message|like to receive|email notifications|remember me|keep me/i.test(label)
      )
        continue;
      // Workday's own box to make the account says only "Yes" or "I accept"; any box the site
      // marked wrong after a try is needed too.
      const needed = box.getAttribute("data-automation-id") === "createAccountCheckbox" || box.getAttribute("aria-invalid") === "true";
      if (needed || box.required || box.getAttribute("aria-required") === "true" || /terms|privacy|agree|consent|acknowledge|read and understood|creating an account/i.test(label))
        mark(box, "terms");
    }
  }

  const captcha =
    [
      ...document.querySelectorAll<HTMLIFrameElement>(
        "iframe[src*='recaptcha'], iframe[src*='hcaptcha'], iframe[src*='challenges.cloudflare.com'], iframe[src*='arkoselabs'], iframe[src*='funcaptcha']",
      ),
    ].some((f) => {
      const box = f.getBoundingClientRect();
      // The invisible kind shows only a small badge in the corner.
      return (
        shown(f) && box.width >= 150 && box.height >= 50 && !/size=invisible/.test(f.src)
      );
    }) &&
    ![
      ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        "[name='g-recaptcha-response'], [name='h-captcha-response'], [name='cf-turnstile-response']",
      ),
    ].some((i) => i.value);

  const message = squash(
    [
      ...document.querySelectorAll(
        "[role='alert'], [aria-live='assertive'], [class*='error' i], [data-automation-id*='error' i]",
      ),
    ]
      .filter(shown)
      .map((e) => (e as HTMLElement).innerText ?? e.textContent)
      .join(" · "),
  ).slice(0, 300);
  return {
    kind,
    sms:
      kind === "code" &&
      /(sent|texted).{0,80}(phone|mobile|sms|text message)/i.test(text) &&
      !/e-?mail/i.test(text),
    captcha,
    verify:
      /(verify|confirm|activate) your (new |candidate )?(e-?mail|account)|e-?mail (has been|was) sent to|check your (e-?mail|inbox)|(sent|emailed) (you )?(an? )?(e-?mail|(verification|confirmation|activation|(password )?reset) (link|e-?mail))/i.test(text),
    signingIn: /sign ?in|account/i.test(
      document.querySelector("[data-automation-id='progressBarActiveStep']")?.textContent ?? "",
    ),
    toSignin: kind === "signup" && signIn !== undefined,
    toSignup: kind === "signin" && signUp !== undefined,
    toReset: kind === "signin" && document.querySelector(`[${MARK}='to-reset']`) !== null,
    submit,
    codeBoxes: codes.length,
    message,
    fingerprint: `${location.href}|${kind}|${typed.length}|${text.length}`,
  };
}

/** What an account here is kept under: SuccessFactors has many companies on one host, each with accounts of its own. Self-contained. */
export function readAccountHost(host: string): string {
  if (!/(^|\.)(successfactors|sapsf)\.(com|eu|cn)$/.test(host)) return host;
  const named = document.querySelector<HTMLInputElement>("input[name='career_company'], input[type='hidden'][name='company']")?.value;
  const company = (named || new URLSearchParams(location.search).get("company") || "").toLowerCase().replace(/[^a-z0-9-]/g, "");
  return company ? `${company}.${host}` : host;
}

/** The Accept of the window a sign-up's privacy statement opened, marked `accept`; false while it can't be clicked. Self-contained. */
export function readAgreement(): boolean {
  const shown = (el: Element) => {
    const box = el.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && getComputedStyle(el).visibility !== "hidden";
  };
  for (const box of [...document.querySelectorAll<HTMLElement>("[role='dialog'], [role='alertdialog'], dialog[open]")].filter(shown)) {
    const accept = [...box.querySelectorAll<HTMLElement>("button, [role='button'], input[type='button'], input[type='submit']")].find(
      (b) => shown(b) && /^(i )?(accept|agree|acknowledge)( (and|&) continue)?$/i.test((b.innerText || b.textContent || (b as HTMLInputElement).value || "").replace(/\s+/g, " ").trim()),
    );
    if (!accept) continue;
    // Some only take it once the statement was scrolled to its end.
    for (const part of [box, ...box.querySelectorAll<HTMLElement>("*")]) if (part.scrollHeight > part.clientHeight) part.scrollTop = part.scrollHeight;
    if ((accept as HTMLButtonElement).disabled || accept.getAttribute("aria-disabled") === "true") return false;
    accept.setAttribute("data-ac-wall", "accept");
    return true;
  }
  return false;
}

/** Something on a sign-in page worded like a way to make an account. */
export interface SignupHint {
  readonly tag: string;
  readonly words: string;
  /** A link with an address (`a[href]`). */
  readonly link: boolean;
  readonly role: string;
  /** It names another screen to switch to, or a click handler of its own. */
  readonly switches: boolean;
  readonly shown: boolean;
  /** readWall clicks it as the sign-up: a button or link it reads, worded as one. */
  readonly read: boolean;
}

/**
 * For the trace, when a sign-in held with no way to make an account found: what on the page is
 * worded like one, and why readWall didn't take it (its words, not a button or link, not shown).
 * Self-contained like readWall; its sign-up words and its buttons are copied from there.
 */
export function readSignupHints(): { readonly passwords: number; readonly hints: readonly SignupHint[] } {
  const LIMIT = 12;
  const squash = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").trim();
  const shown = (el: Element) => {
    const box = el.getBoundingClientRect();
    return box.width > 1 && box.height > 1 && getComputedStyle(el).visibility !== "hidden";
  };
  const BUTTONS =
    "button, [role='button'], input[type='submit'], input[type='button'], a[href], [role='link'], [role='tab']";
  const SIGN_UP =
    /^(create (an |my |your |new )*(candidate )?(account|profile)|sign ?up( now)?|register( now)?|new user\??|don['’]t have an account( yet)?\??)$/i;
  const ACCOUNT = /account|regist|sign ?up|create|join|new (user|candidate)|first time|profile/i;
  const COOKIE = /cookie/i;
  const wordsOf = (el: HTMLElement) =>
    squash(el.innerText || el.textContent || el.getAttribute("aria-label") || (el as HTMLInputElement).value);
  const hits: SignupHint[] = [];
  for (const el of document.body?.querySelectorAll<HTMLElement>("*") ?? []) {
    if (/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|SELECT|OPTION|svg)$/i.test(el.tagName)) continue;
    const words = wordsOf(el);
    if (words.length < 2 || words.length > 80 || !ACCOUNT.test(words) || COOKIE.test(words)) continue;
    // The innermost element so worded, unless it's the button or link itself.
    const clickable = el.matches(BUTTONS);
    if (!clickable && [...el.children].some((c) => ACCOUNT.test(wordsOf(c as HTMLElement)))) continue;
    const on = shown(el);
    hits.push({
      tag: el.tagName.toLowerCase(),
      words: words.slice(0, 80),
      link: el.matches("a[href]"),
      role: el.getAttribute("role") ?? "",
      switches: [...el.attributes].some((a) => /^(onclick|data-.*(screen|switch|target|toggle|action).*)$/i.test(a.name)),
      shown: on,
      read: on && clickable && SIGN_UP.test(words),
    });
  }
  // What's shown first: a hidden screen's own words come only after.
  hits.sort((a, b) => Number(b.shown) - Number(a.shown));
  const passwords = [...document.querySelectorAll<HTMLInputElement>("input[type='password']")].filter(shown).length;
  return { passwords, hints: hits.slice(0, LIMIT) };
}

export interface Onward {
  readonly kind: "submit" | "next";
  readonly text: string;
  readonly disabled: boolean;
  /** Not on show (only with `closedToo`): never clicked, it says a part of the form has to be opened first. */
  readonly hidden?: boolean;
  /** A job page's bare Apply with nothing on the page filled: it opens the form, it sends nothing. */
  readonly jobPage?: boolean;
  /** For the trace: the button belongs to a form with fields (inside it, or tied to it by `form=`). */
  readonly inForm?: boolean;
  /** For the trace: filled fields on the page outside that form (all of them when it has none). */
  readonly filledOutside?: number;
}

/** The button that takes this page on, marked data-ac-send; Next wins over Submit beside it. */
export function readOnward(closedToo = false): Onward | null {
  const SUBMIT =
    /^(submit( (my |your |the |this )?(job )?(application|profile|form))?|send (my |your )?application|apply( now)?|finish|complete (my |your )?application|(review|agree) (and|&) submit|(bewerbung )?(absenden|abschicken)|bewerbung senden|jetzt bewerben)$/i;
  const NEXT =
    /^(next( step| page)?|continue|save (and|&) (continue|next)|proceed|review( (my |your )?application)?|weiter|fortfahren)$/i;
  const NEVER = /linkedin|indeed|google|facebook|seek/i;
  for (const old of document.querySelectorAll("[data-ac-send]"))
    old.removeAttribute("data-ac-send");
  const shown = (el: Element) => {
    const box = el.getBoundingClientRect();
    return (
      box.width > 1 &&
      box.height > 1 &&
      getComputedStyle(el).visibility !== "hidden"
    );
  };
  const words = (b: HTMLElement) =>
    (
      b.innerText ||
      b.textContent ||
      (b as HTMLInputElement).value ||
      b.getAttribute("aria-label") ||
      ""
    )
      .replace(/[^\p{L}\p{N}&\s]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  const hasFields = (form: Element | null) =>
    form?.querySelector(
      "input:not([type='hidden']):not([type='submit']):not([type='search']), select, textarea",
    ) != null;
  const all = [
    ...document.querySelectorAll<HTMLElement>(
      "button, [role='button'], input[type='submit'], input[type='button']",
    ),
  ].filter(
    (b) =>
      shown(b) && !b.closest("header, nav, footer header") && !NEVER.test(words(b)),
  );
  const last = (pattern: RegExp) => {
    const hits = all.filter((b) => pattern.test(words(b)));
    const inForm = hits.filter((b) => hasFields(b.closest("form")));
    return {
      button: inForm[inForm.length - 1] ?? hits[hits.length - 1],
      inForm: inForm.length > 0,
    };
  };
  const next = last(NEXT);
  const submit = last(SUBMIT);
  const useNext = next.button && (!submit.button || (next.inForm && submit.inForm));
  // No Next or Submit: a form's own button worded like a job page's Apply (an embedded careers form's
  // "Apply for this position"). The first one past a field already filled here, never a job page's Apply
  // before its form; it's sent as a Submit, with every check a Submit gets.
  const OWN_APPLY = /^apply (for|to) (this|the) (job|position|role|opening|vacancy)$/i;
  const filledHere = () =>
    [
      ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        "input:not([type='hidden']):not([type='submit']):not([type='button']):not([type='search']), textarea",
      ),
    ].filter((i) => {
      if (i.closest("header, nav")) return false;
      if (i instanceof HTMLInputElement && (i.type === "checkbox" || i.type === "radio")) return i.checked;
      if (i instanceof HTMLInputElement && i.type === "file") return (i.files?.length ?? 0) > 0;
      return i.value.trim() !== "";
    });
  const ownApply = () => {
    const filled = filledHere();
    return all.find(
      (b) =>
        OWN_APPLY.test(words(b)) &&
        filled.some((f) => (f.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0),
    );
  };
  // A numbered step whose form has no button but its own Save (Avature, signed in): on to the next
  // step, or on the last one the Submit, with every check a Submit gets.
  const step = document.querySelector("[aria-current='step'][aria-valuenow][aria-valuemax]");
  const saves = step
    ? all.filter((b) => (b as HTMLButtonElement).type === "submit" && /^save$/i.test(words(b)) && hasFields(b.closest("form")))
    : [];
  const stepSave = saves.length === 1 ? saves[0] : undefined;
  const button = (useNext ? next.button : submit.button) ?? ownApply() ?? stepSave;
  const isNext = useNext || (button === stepSave && Number(step?.getAttribute("aria-valuenow")) < Number(step?.getAttribute("aria-valuemax")));
  if (!button) {
    // Next in a part of the form that stayed closed though its field is filled (Avature's upload):
    // never a Submit, which may belong to a later step.
    const hidden = closedToo
      ? [...document.querySelectorAll<HTMLButtonElement>("button, input[type='submit']")].filter(
          (b) =>
            !shown(b) && !b.disabled && NEXT.test(words(b)) && !b.closest("header, nav, footer") &&
            [...(b.closest("form")?.querySelectorAll<HTMLInputElement>("input:not([type='hidden']):not([type='submit'])") ?? [])].some((i) => i.files?.length || (i.type !== "checkbox" && i.type !== "radio" && i.type !== "file" && i.value)),
        )
      : [];
    if (hidden.length !== 1 || !hidden[0]) return null;
    return { kind: "next", text: words(hidden[0]), disabled: false, hidden: true };
  }
  // An open dialog over the page (a sign-in or an upload over the job's own Apply): a button behind
  // it takes no click, so it's never the one sent and the page is held. A cookie banner is cleared
  // before the click, so it doesn't count.
  const modal = (d: Element) => {
    try {
      return d.matches(":modal");
    } catch {
      return false;
    }
  };
  const behind = [
    ...document.querySelectorAll<HTMLElement>("[aria-modal='true'], [role='dialog'], [role='alertdialog'], dialog[open]"),
  ].some(
    (d) =>
      shown(d) &&
      !d.contains(button) &&
      !/\bcookies?\b/i.test(d.textContent ?? "") &&
      (d.getAttribute("aria-modal") === "true" || modal(d) || button.closest("[aria-hidden='true'], [inert]") !== null),
  );
  // A small popup open beside it (a phone field's country list) leaves it clickable: what a click at
  // its middle reaches decides, when the page can tell.
  const reached = () => {
    if (typeof document.elementFromPoint !== "function") return false;
    button.scrollIntoView?.({ block: "center", inline: "center" });
    const box = button.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && button.contains(hit);
  };
  if (behind && !reached()) return null;
  button.setAttribute("data-ac-send", "1");
  // A job page's own bare Apply with nothing on the page filled (a region picker is no field of
  // ours): it leads to the form, so the controller clicks it on as a Next, never as the Submit.
  const jobPage =
    !useNext && /^(apply( now)?|jetzt bewerben)$/i.test(words(button)) && filledHere().length === 0;
  return {
    kind: isNext ? "next" : "submit",
    text: words(button),
    disabled:
      (button as HTMLButtonElement).disabled === true ||
      button.getAttribute("aria-disabled") === "true",
    ...(jobPage ? { jobPage: true } : {}),
    // For the send event: is it the button of a form with fields (inside it, or tied by `form=`),
    // and how many filled fields would its click leave behind, outside that form.
    ...(() => {
      const form = (button as HTMLButtonElement).form ?? button.closest("form");
      return {
        inForm: hasFields(form),
        filledOutside: filledHere().filter((f) => !form || (f.form !== form && !form.contains(f))).length,
      };
    })(),
  };
}
