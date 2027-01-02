import type {
  ElementHandle,
  Frame,
  Page,
} from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";
import { bestCountryOption } from "../fill/countries";
import { sleep } from "../fill/options";
import { DETACHED } from "../fill/run-tab";
import { within } from "../fill/trusted";
import { errorText } from "../trace/recorder";
import { readAccountHost, readAgreement, readWall, type Wall } from "./page-parts";

/**
 * Past a site's sign-up, sign-in or emailed code on your behalf: your email, a password of the
 * site's own (kept by the server) and the code read from your Gmail. An account you already have
 * there gets a new password through the site's "Forgot your password?". A captcha or a code sent
 * to your phone holds the application instead. Only email that came after the site was asked
 * to send it is ever used.
 */

export interface SiteAccount {
  readonly host: string;
  readonly email: string;
  readonly password: string;
  /** Where you live, from your saved answers: some sites ask before the sign-up. */
  readonly country?: string | null;
  /** Your name and phone, for a sign-up that asks for them (SuccessFactors). */
  readonly firstName?: string | null;
  readonly lastName?: string | null;
  readonly phone?: string | null;
  /** The site accepted it before: sign in rather than up. */
  readonly ready: boolean;
}

export interface WallApi {
  readonly account: (host: string) => Promise<SiteAccount>;
  readonly accountReady: (host: string) => Promise<unknown>;
  /** A new password for the site, kept instead of the one it refused. */
  readonly renew: (host: string) => Promise<SiteAccount>;
  /** The code or link the site emailed since then; both null when none came yet. */
  readonly verification: (
    host: string,
    since: string,
    /** No new email came: an older one's confirmation link that was never opened. Never a code. */
    older?: boolean,
  ) => Promise<{ readonly code: string | null; readonly link: string | null }>;
  /** Opens a confirmation link, away from the application's own tab. */
  readonly openLink: (url: string) => Promise<void>;
  readonly note: (message: string) => void;
}

/** none: nothing in the way; passed: something was, and isn't now; held: it needs you. */
export type WallResult =
  | { readonly kind: "none" | "passed" }
  | { readonly kind: "held"; readonly reason: string };

export interface WallTiming {
  readonly settleMs: number;
  readonly mailPollMs: number;
  readonly mailWaitMs: number;
}
const TIMING: WallTiming = {
  settleMs: 12_000,
  mailPollMs: 5_000,
  mailWaitMs: 120_000,
};
const MAX_ROUNDS = 10;
const EMPTY_READS = 3;
const READ_MS = 10_000;

const EXISTS =
  /already (exists?|registered|in use|taken|have an account|associated)|(account|user|e-?mail).{0,30}(exists|in use|taken)/i;

const held = (reason: string): WallResult => ({ kind: "held", reason });

/** The frame with the wall in it (iCIMS signs you in inside a frame). */
async function findWall(page: Page): Promise<{ frame: Frame; wall: Wall } | null> {
  const main = page.mainFrame();
  let first: { frame: Frame; wall: Wall } | null = null;
  for (const frame of [main, ...main.childFrames()].slice(0, 6)) {
    const wall = await Promise.race([
      frame.evaluate(readWall).catch(() => null),
      sleep(READ_MS).then(() => null),
    ]);
    if (!wall) continue;
    if (wall.kind) return { frame, wall };
    first ??= { frame, wall };
  }
  return first;
}

const CAPTCHA_WAIT_MS = 12_000;
const FRAME_READ_MS = 5_000;

/** An unsolved captcha on the page; some clear by themselves, so it's given a moment. */
export async function captchaShowing(page: Page): Promise<boolean> {
  const deadline = Date.now() + CAPTCHA_WAIT_MS;
  for (;;) {
    const main = page.mainFrame();
    const walls = await Promise.all(
      [main, ...main.childFrames()].map((f) =>
        within(() => f.evaluate(readWall), FRAME_READ_MS).catch(() => null),
      ),
    );
    if (!walls.some((w) => w?.captcha)) return false;
    if (Date.now() > deadline) return true;
    await sleep(1_500);
  }
}

/**
 * A captcha the form still waits for, also an invisible one that only asks once Submit is clicked
 * (Lever): every box for its answer is empty, and the form with its button is still there.
 */
export async function unsolvedCaptcha(page: Page): Promise<boolean> {
  const main = page.mainFrame();
  const found = await Promise.all(
    [main, ...main.childFrames()].map((f) =>
      within(
        () =>
          f.evaluate(() => {
            const answers = [
              ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
                "[name='g-recaptcha-response'], [name='h-captcha-response'], [name='cf-turnstile-response']",
              ),
            ].filter((a) => a.closest("form")?.querySelector("button, input[type='submit']"));
            return answers.length > 0 && answers.every((a) => !a.value);
          }),
        FRAME_READ_MS,
      ).catch(() => false),
    ),
  );
  return found.some(Boolean);
}

async function type(page: Page, box: ElementHandle, value: string): Promise<void> {
  await box.click();
  // Something over the box took the click (a cookie banner, the password's own hints): what was typed
  // went nowhere (SuccessFactors).
  await box.evaluate((b) => {
    if (document.activeElement !== b) (b as HTMLElement).focus();
  });
  // Only when there's something to clear: in a code's linked boxes Backspace in an empty one goes
  // back and empties the one before (Oracle).
  if (await box.evaluate((b) => (b as HTMLInputElement).value !== "")) {
    await page.keyboard.down("Control");
    await page.keyboard.press("a");
    await page.keyboard.up("Control");
    await page.keyboard.press("Backspace");
  }
  await page.keyboard.type(value);
}

const OPTION_WAIT_MS = 5_000;
/** Types the country and clicks its own choice, never one that only contains it. */
async function pickCountry(page: Page, frame: Frame, country: string): Promise<boolean> {
  const [box] = await marked(frame, "country");
  if (!box) return false;
  await type(page, box, country);
  const until = Date.now() + OPTION_WAIT_MS;
  while (Date.now() < until) {
    for (const option of await frame.$$("[role='option']"))
      if (await option.evaluate((o, want) => (o.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase() === want.toLowerCase(), country)) {
        await option.click();
        return true;
      }
    await sleep(200);
  }
  return false;
}

const AGREEMENT_WAIT_MS = 10_000;
/** Opens the sign-up's privacy statement and accepts it; the site says so itself when that didn't work. */
async function acceptStatement(frame: Frame): Promise<void> {
  const [link] = await marked(frame, "agreement");
  if (!link) return;
  await link.click();
  for (const until = Date.now() + AGREEMENT_WAIT_MS; Date.now() < until; await sleep(300)) {
    if (!(await frame.evaluate(readAgreement))) continue;
    await (await marked(frame, "accept"))[0]?.click();
    await sleep(500);
    return;
  }
}

/** Picks the country in a list (also "India (+91)"); the choice's words, "" when there was none. */
async function selectCountry(frame: Frame, as: string, country: string): Promise<string> {
  const [list] = await marked(frame, as);
  const options = (await list?.evaluate((s) => [...(s as HTMLSelectElement).options].map((o) => ({ value: o.value, text: o.text })))) ?? [];
  const chosen = options[bestCountryOption(options.map((o) => o.text), country) ?? -1];
  if (!list || !chosen) return "";
  await list.select(chosen.value);
  return chosen.text;
}

/** What a sign-up asks for besides email, password and terms. */
async function fillDetails(page: Page, frame: Frame, account: SiteAccount): Promise<void> {
  const country = account.country ?? "";
  // First: the privacy statement is the country's own, and the page may draw its fields again.
  if (await selectCountry(frame, "country", country)) {
    await sleep(1_000);
    await frame.evaluate(readWall);
  }
  const dial = /\+\s?(\d+)/.exec(await selectCountry(frame, "dial", country))?.[1];
  const digits = (account.phone ?? "").replace(/\D/g, "");
  const phone = !dial ? account.phone : account.phone?.trim().startsWith("+") && digits.startsWith(dial) ? digits.slice(dial.length) : digits;
  for (const [as, value] of [["email-again", account.email], ["first-name", account.firstName], ["last-name", account.lastName], ["phone", phone]] as const) {
    const [box] = await marked(frame, as);
    if (box && value) await type(page, box, value);
  }
  for (const choice of await marked(frame, "choice")) await choice.evaluate((r) => (r as HTMLInputElement).click());
}

const marked = (frame: Frame, as: string) => frame.$$(`[data-ac-wall="${as}"]`);

const hostOf = (frame: Frame): string => new URL(frame.url()).hostname;

/** Waits until the page differs from `before`; what it shows then (or still). */
async function settled(page: Page, before: string, ms: number) {
  const deadline = Date.now() + ms;
  let empty = 0;
  for (;;) {
    await sleep(Math.min(1_000, ms / 4));
    const now = await findWall(page);
    const between = now?.wall.kind === null && now.wall.signingIn && !now.wall.verify;
    // Nothing in the way is believed only when it stays so: sites show a blank page in between.
    empty = now?.wall.kind === null && !now.wall.message && !now.wall.verify ? empty + 1 : 0;
    if (now && !between && (empty === 0 || empty > EMPTY_READS) && (now.wall.fingerprint !== before || now.wall.message)) return now;
    if (Date.now() > deadline) return now;
  }
}

async function waitForMail(
  api: WallApi,
  host: string,
  since: string,
  timing: WallTiming,
  stopped: () => boolean,
  /** Typed in before: the mailbox still has it, the site wants another. */
  used = "",
  /** Whether the page still wants one: a code page that lingers after taking the code goes away (Oracle). */
  asking?: () => Promise<boolean>,
) {
  const deadline = Date.now() + timing.mailWaitMs;
  while (!stopped()) {
    const found = await api.verification(host, since);
    if ((found.code && found.code !== used) || found.link) return found;
    if (used && asking && !(await asking())) return "gone" as const;
    if (Date.now() > deadline) return null;
    await sleep(timing.mailPollMs);
  }
  return null;
}

export async function passWall(
  page: Page,
  api: WallApi,
  options: {
    /** When whatever emails the code was clicked. */
    readonly since: Date;
    readonly stopped: () => boolean;
    /** After Submit: only a code is expected, never a sign-up. */
    readonly codeOnly?: boolean;
    /** The site said you have an account: signed in to, never made. */
    readonly accountExists?: boolean;
    readonly timing?: WallTiming;
  },
): Promise<WallResult> {
  const timing = options.timing ?? TIMING;
  let since = options.since.toISOString();
  let account: SiteAccount | null = null;
  /** The account exists now: sign in, don't sign up. */
  let signIn = options.accountExists ?? false;
  let touched = false;
  /** When an account was made here just now: its confirmation email comes after that. */
  let madeAt = "";
  let usedCode = "";
  /** "Forgot your password?" was clicked: the page to come back to, and when the link was asked for. */
  let reset: { readonly back: string; readonly askedAt: string } | null = null;
  /** The emailed link to set a new password is open. */
  let renewing = false;
  const tried = new Map<string, number>();
  /** Times this kind of page was answered already: the same page again means it was refused. */
  const again = (kind: string) => {
    const times = (tried.get(kind) ?? 0) + 1;
    tried.set(kind, times);
    return times;
  };
  let found = await findWall(page);
  const canReset = (wall: Wall) => wall.toReset && !tried.has("reset");
  /** The saved password was refused, or there was none: the site's own way to set a new one. */
  const startReset = async (frame: Frame, wall: Wall): Promise<null> => {
    again("reset");
    for (const step of ["email", "link", "signin"]) tried.delete(step);
    api.note(`${hostOf(frame)} didn't take the password: asking it for a new one`);
    reset = { back: page.url(), askedAt: "" };
    await (await marked(frame, "to-reset"))[0]?.click();
    touched = true;
    found = await settled(page, wall.fingerprint, timing.settleMs);
    return null;
  };
  /** Answers the page that shows now; null to look again. */
  const answer = async (): Promise<WallResult | null> => {
    if (options.stopped()) return held("Stopped");
    if (!found) return touched ? { kind: "passed" } : { kind: "none" };
    const { frame, wall } = found;
    if (reset?.askedAt && !renewing) {
      const host = hostOf(frame);
      if (wall.captcha) return held("The site shows a captcha");
      api.note(`${host} is emailing a link to set a new password`);
      const mail = await waitForMail(api, host, reset.askedAt, timing, options.stopped);
      if (mail === "gone" || !mail?.link) return held(`The email to set a new password on ${host} didn't arrive`);
      account = { ...account, ...(await api.renew(account?.host ?? host)) };
      renewing = true;
      await page.goto(mail.link, { waitUntil: "domcontentloaded" }).catch(() => null);
      found = await settled(page, "", timing.settleMs);
      return null;
    }
    const relevant = options.codeOnly ? wall.kind === "code" : wall.kind !== null;
    if (!relevant && !(touched && wall.verify)) {
      if (account && !account.ready) await api.accountReady(account.host);
      return touched ? { kind: "passed" } : { kind: "none" };
    }
    if (wall.captcha) return held("The site shows a captcha");
    if (wall.sms) return held("The site sent a code to your phone");
    const host = hostOf(frame);

    if (wall.kind === "code") {
      if (again("code") > 2) return held(`The site didn't accept the emailed code (${wall.message || "no reason given"})`);
      api.note(`${host} asks for the code it emailed`);
      const mail = await waitForMail(api, host, since, timing, options.stopped, usedCode, async () => (await findWall(page))?.wall.kind === "code");
      if (mail === "gone") {
        found = await findWall(page);
        return null;
      }
      if (!mail?.code || mail.code === usedCode)
        return held("The code the site emailed didn't arrive");
      usedCode = mail.code;
      const boxes = await marked(frame, "code");
      if (!boxes[0]) return held("The code's box went away");
      if (boxes.length > 1 && boxes.length >= mail.code.length) {
        for (const [i, digit] of [...mail.code].entries())
          if (boxes[i]) await type(page, boxes[i], digit);
      } else await type(page, boxes[0], mail.code);
      touched = true;
      since = new Date().toISOString();
      await sleep(500);
      // Some sites go on by themselves once the last digit is in.
      const after = await findWall(page);
      if (after?.wall.kind === "code") {
        const [go] = await marked(after.frame, "submit");
        if (go) await go.click();
        found = await settled(page, after.wall.fingerprint, timing.settleMs);
      } else found = after ?? (await settled(page, wall.fingerprint, timing.settleMs));
      // Still the code's page, with nothing said against it: it's being checked (Oracle).
      const checked = Date.now() + timing.settleMs;
      while (found?.wall.kind === "code" && !found.wall.message && Date.now() < checked && !options.stopped()) {
        await sleep(Math.min(1_000, timing.settleMs / 4));
        found = await findWall(page);
      }
      return null;
    }

    if (wall.kind === "method") {
      if (again("method") > 3) return held(`Signing in with email doesn't open on ${host}`);
      await (await marked(frame, "submit"))[0]?.click();
      touched = true;
      found = await settled(page, wall.fingerprint, timing.settleMs);
      return null;
    }

    if (wall.kind === "country") {
      // Not kept as the account: none is made yet, so nothing here says it works.
      const { country } = await api.account(host);
      if (again("country") > 1) return held(`${host} didn't go on after the country was chosen`);
      if (!country || !(await pickCountry(page, frame, country)))
        return held(`${host} asks for your country before signing up, and it couldn't be chosen`);
      api.note(`${host} asks where you live before signing up: ${country}`);
      touched = true;
      await sleep(500);
      // What the country brought up (its privacy notice) is agreed to like any sign-up's.
      const now = (await findWall(page)) ?? found;
      for (const as of ["terms", "choice"]) for (const terms of await marked(now.frame, as)) await terms.evaluate((b) => (b as HTMLInputElement).click());
      const [go] = await marked(now.frame, "submit");
      if (!go) return held(`No button to go on with on ${host}`);
      await go.click();
      found = await settled(page, now.wall.fingerprint, timing.settleMs);
      // Its window stays a moment after Submit.
      const until = Date.now() + timing.settleMs;
      while (found?.wall.kind === "country" && Date.now() < until && !options.stopped()) {
        await sleep(Math.min(1_000, timing.settleMs / 4));
        found = await findWall(page);
      }
      return null;
    }

    // It emailed a link to confirm the account you just made (or refuses it until you do).
    const refusedNew = madeAt !== "" && wall.kind === "signin" && wall.message !== "" && tried.has("signin");
    if (touched && (wall.verify || refusedNew) && !tried.has("link")) {
      again("link");
      api.note(`${host} wants the new account confirmed by email`);
      const fresh = await waitForMail(api, host, madeAt || since, timing, options.stopped);
      // Sent before (an account made on an earlier try): its link still works if it was never opened.
      const mail = fresh !== "gone" && fresh?.link ? fresh : await api.verification(host, madeAt || since, true);
      if (!mail?.link) {
        // Setting a new password confirms the address too, by its own new email.
        found = await findWall(page);
        if (found && canReset(found.wall)) return startReset(found.frame, found.wall);
        return held("The email to confirm the new account didn't arrive");
      }
      await api.openLink(mail.link);
      signIn = true;
      tried.delete("signin");
      await page.reload({ waitUntil: "domcontentloaded" }).catch(() => null);
      found = await settled(page, "", timing.settleMs);
      return null;
    }
    if (wall.kind === null) return held("The site wants the new account confirmed first");

    account ??= await api.account(await frame.evaluate(readAccountHost, host));
    const creating = (!account.ready && !signIn) || renewing;
    if (wall.kind === "signup" && !creating) {
      if (!wall.toSignin || again("to-signin") > 2) return held(`Couldn't find the sign-in on ${host}`);
      await (await marked(frame, "to-signin"))[0]?.click();
      touched = true;
      found = await settled(page, wall.fingerprint, timing.settleMs);
      return null;
    }
    if (wall.kind === "signin" && creating) {
      if (!wall.toSignup || again("to-signup") > 1)
        return held(`${host} wants a sign-in and shows no way to make an account`);
      await (await marked(frame, "to-signup"))[0]?.click();
      touched = true;
      found = await settled(page, wall.fingerprint, timing.settleMs);
      return null;
    }
    // Signed in and refused: the saved password isn't the site's (yours from before, or one it lost).
    // Refused without a word: after the second try.
    if (wall.kind === "signin" && !creating && (wall.message ? tried.has("signin") : (tried.get("signin") ?? 0) > 1) && canReset(wall))
      return startReset(frame, wall);
    if (again(wall.kind) > (wall.kind === "email" ? 1 : 2))
      // Refused without a word while an invisible captcha waits for an answer (iCIMS).
      return held(!wall.message && (await unsolvedCaptcha(page)) ? `${host} shows a captcha` : `${host} didn't accept the ${wall.kind === "signup" ? "new account" : "sign-in"}${wall.message ? `: ${wall.message}` : ""}`);

    if (wall.kind === "signup") await fillDetails(page, frame, account);
    const [email] = await marked(frame, "email");
    if (email) await type(page, email, account.email);
    for (const box of await marked(frame, "password"))
      await type(page, box, account.password);
    for (const box of await marked(frame, "terms")) {
      await box.click().catch(() => {});
      // A styled box: its own input is covered, so it's ticked from inside the page.
      if (!(await box.evaluate((b) => (b as HTMLInputElement).checked)))
        await box.evaluate((b) => (b as HTMLInputElement).click());
    }
    await acceptStatement(frame);
    const [go] = await marked(frame, "submit");
    if (!go) return held(`No button to go on with on ${host}`);
    since = new Date().toISOString();
    if (reset && !reset.askedAt && wall.kind === "email") reset = { ...reset, askedAt: since };
    await go.click();
    touched = true;
    api.note(
      renewing ? `Set a new password on ${host}` : wall.kind === "signup" ? `Made an account on ${host}` : `Signed in on ${host}`,
    );
    found = await settled(page, wall.fingerprint, timing.settleMs);
    if (renewing && reset) {
      // Back to the sign-in it came from, to sign in with the new password. Done: never asked for twice.
      const { back } = reset;
      renewing = false;
      reset = null;
      signIn = true;
      tried.delete("signin");
      await page.goto(back, { waitUntil: "domcontentloaded" }).catch(() => null);
      found = await settled(page, "", timing.settleMs);
      return null;
    }
    if (found?.wall.kind === "signup" && EXISTS.test(found.wall.message)) {
      // Made by an earlier try that stopped before saying so, or yours from before: one sign-in tells.
      signIn = true;
      tried.delete("signup");
    } else if (wall.kind === "signup" && found?.wall.kind !== "signup") madeAt = since;
    if (!madeAt && found?.wall.kind === "signin" && signIn && !account.ready && found.wall.message && tried.get("signin") && !canReset(found.wall))
      return held(`You already have an account on ${host}, with your own password`);
    if (wall.kind === "signup" && found?.wall.kind === "signin") signIn = true;
    return null;
  };
  for (let round = 0; round < MAX_ROUNDS; round++) {
    try {
      const result = await answer();
      if (result) return result;
    } catch (error) {
      // The site went on to its next page meanwhile (after a sign-in it accepted late), or only
      // took the sign-in's fields away (Workday: "not clickable or not an Element").
      if (!DETACHED.test(errorText(error)) && !/not clickable/i.test(errorText(error))) throw error;
      found = await settled(page, "", timing.settleMs);
    }
  }
  return held("Couldn't get past the site's sign-in");
}
