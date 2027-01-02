/**
 * After a Workday application, some employers ask for more in their Candidate Home (a questionnaire,
 * a policy to acknowledge, a test), by an email worded any way: the application waits until it's
 * done. The email only says to look; the Candidate Home's list says what's to do. This signs in
 * there with the account the application made, answers each questionnaire as the forms are
 * answered (/plans/:jobId/page), ticks "I agree" on a policy to acknowledge, and submits. A test,
 * an offer or anything else is yours, and so is a required question without an answer.
 */
import type { Page } from "puppeteer-core";
import type { InboxMessage } from "./confirm.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** By then the employer has moved on. */
const WITHIN_MS = 30 * DAY_MS;
const LOAD_MS = 40_000;
const SETTLE_MS = 3_000;
const MAX_TASKS = 6;
/** Workday swallows the first click on its Sign In now and then. */
const SIGN_IN_CLICKS = 4;
const SIGN_IN_WAIT_MS = 9_000;
/** The list may still show a task just sent. */
const RELOADS = 3;

const ASKS = /a task awaits you|action (is )?(needed|required)|questionnaire|assessment/i;
const QUESTIONNAIRE = /questionnaire/i;
const ACKNOWLEDGE = /\backnowledge(ment)?\b/i;
const YOURS = /\b(offer|contract|assessment|test|background|sign|signature|interview)\b/i;
/** What only you can do starts with this, in what's left. */
export const YOURS_TO_DO = "Yours to do";

/** What a task on the list is to this: answered, acknowledged, or left to you. */
export function taskKind(title: string): "questionnaire" | "acknowledge" | "yours" {
  if (YOURS.test(title)) return "yours";
  return QUESTIONNAIRE.test(title) ? "questionnaire" : ACKNOWLEDGE.test(title) ? "acknowledge" : "yours";
}

export interface WorkdayTask {
  readonly messageId: string;
  readonly jobId: string;
}

/** Emails asking for something after the application, from any sender, matched by Job Ops to a job, not handled yet. */
export function workdayTasks(items: readonly InboxMessage[], done: ReadonlySet<string>, now: Date): WorkdayTask[] {
  return items
    .filter((m) => ASKS.test(m.subject))
    .filter((m) => m.matchedJobId && !done.has(m.id) && now.getTime() - m.receivedAt < WITHIN_MS)
    .map((m) => ({ messageId: m.id, jobId: m.matchedJobId as string }));
}

/** The Candidate Home of the Workday site the application went through, from its run's trail. */
export function candidateHome(texts: readonly string[]): string | null {
  for (const text of [...texts].reverse()) {
    const site = /https:\/\/([\w-]+\.wd\d+\.myworkdayjobs\.com)\/(?:[a-z]{2}-[A-Z]{2}\/)?([\w-]+)\/(?:job|details|userHome|login)\b/.exec(text);
    if (site) return `https://${site[1]}/${site[2]}/userHome`;
  }
  return null;
}

export interface TaskField {
  readonly ref: string;
  readonly key: string;
  readonly label: string;
  readonly kind: "text" | "textarea" | "radio" | "checkbox" | "dropdown";
  readonly required: boolean;
  readonly options: string[];
}
export interface TaskEntry {
  readonly ref: string;
  readonly status: string;
  readonly value: string | null;
  readonly check?: string;
}
export interface Account {
  readonly email: string;
  readonly password: string;
}
export interface TasksResult {
  readonly done: number;
  readonly left: string[];
}

const text = (page: Page): Promise<string> => page.evaluate(() => document.body.innerText);
/** Buttons by what they show (Workday names them for screen readers differently). */
async function buttons(page: Page, name: string) {
  const all = await page.$$("button, [role=button]");
  const shown = await Promise.all(all.map((b) => b.evaluate((e) => (e as HTMLElement).innerText.trim())));
  return all.filter((_, i) => shown[i] === name);
}
/** The To Do list's tasks: the button that opens each, and what it is. */
async function todo(page: Page) {
  const found = await Promise.all(["Start", "Review", "Continue", "Resume"].map((name) => buttons(page, name)));
  const rows = await Promise.all(
    found.flat().map(async (button) => ({
      button,
      ...(await button.evaluate((e) => {
        const row = e.closest("[data-automation-id='taskListRow']");
        const box = (row ?? e.parentElement) as HTMLElement | null;
        const name = (e as HTMLElement).innerText.trim();
        return { listed: row !== null || name === "Start", top: e.getBoundingClientRect().top, title: (box?.innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 200) };
      })),
    })),
  );
  return rows.filter((r) => r.listed).sort((a, b) => a.top - b.top);
}
/** How many the list says are left, or null while it draws. */
const todoCount = (body: string): number | null => {
  const count = /to do \((\d+)\)/i.exec(body)?.[1];
  return count === undefined ? null : Number(count);
};
async function listDrawn(page: Page): Promise<boolean> {
  if (!(await waitFor(page, (body) => todoCount(body) !== null))) return false;
  const until = Date.now() + LOAD_MS;
  while (Date.now() < until) {
    if (todoCount(await text(page)) === 0 || (await todo(page)).length) return true;
    await new Promise((r) => setTimeout(r, 1_000));
  }
  return false;
}
/** The list read anew: as it was before Submit, a task done still shows on it. */
async function countAfter(page: Page, home: string, before: number): Promise<number | null> {
  for (let i = 0; i < RELOADS; i++) {
    await page.goto(home, { waitUntil: "domcontentloaded" });
    const count = (await listDrawn(page)) ? todoCount(await text(page)) : null;
    if (count !== null && count < before) return count;
    if (i === RELOADS - 1) return count;
    await new Promise((r) => setTimeout(r, SETTLE_MS));
  }
  return null;
}

async function waitFor(page: Page, test: (body: string) => boolean, ms = LOAD_MS): Promise<boolean> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (test(await text(page).catch(() => ""))) return true;
    await new Promise((r) => setTimeout(r, 1_000));
  }
  return false;
}

async function signIn(page: Page, home: string, account: Account): Promise<void> {
  await page.goto(home, { waitUntil: "domcontentloaded" });
  await waitFor(page, (body) => /my tasks|email address/i.test(body));
  if (await page.$("input[data-automation-id='email']")) {
    await page.type("input[data-automation-id='email']", account.email);
    await page.type("input[data-automation-id='password']", account.password);
    for (let i = 0; i < SIGN_IN_CLICKS; i++) {
      // Workday lays a click catcher over its Sign In button.
      const button = (await page.$("[data-automation-id='click_filter'][aria-label='Sign In']")) ?? (await page.$("button[data-automation-id='signInSubmitButton']"));
      await button?.click().catch(() => undefined);
      if (await waitFor(page, (body) => /my tasks/i.test(body), SIGN_IN_WAIT_MS)) break;
      // Refused, or on its way: clicked again only while the filled form just stays there.
      const stays = await page.$eval("input[data-automation-id='password']", (e) => (e as HTMLInputElement).value !== "").catch(() => false);
      if (!stays || (await page.$("[data-automation-id='errorMessage'], [role='alert']"))) break;
    }
  }
  if (!(await waitFor(page, (body) => /my tasks/i.test(body)))) throw new Error(`Couldn't sign in to ${new URL(home).host}`);
  // The task list draws a moment after its heading.
  if (!(await listDrawn(page))) throw new Error(`The task list at ${new URL(home).host} didn't draw`);
}

/** The open task's questions, each control tagged so it can be found again. */
/** Workday's lists are buttons whose choices exist only while open. */
const LIST = "button[aria-haspopup='listbox']";
const OPEN_OPTIONS = "[role='listbox']:not([data-automation-id='selectedItemList']) [role='option']";
const NOT_A_CHOICE = /^(select one|no items\.?|no results?( found)?\.?|)$/i;
const OPTION_WAIT_MS = 5_000;

/** The open task's questions, each tagged so it can be found again. */
const readTask = (page: Page): Promise<TaskField[]> =>
  page.evaluate((list) => {
    const optional = /responses to the following questions are optional/i.test(document.body.innerText);
    const labelOf = (input: HTMLInputElement) => document.querySelector(`label[for="${CSS.escape(input.id)}"]`)?.textContent?.trim() || input.closest("label")?.textContent?.trim() || input.value;
    return [...document.querySelectorAll("fieldset")].flatMap((set, i) => {
      const label = set.querySelector("legend")?.textContent?.replace(/\s+/g, " ").trim() ?? "";
      const radios = [...set.querySelectorAll<HTMLInputElement>("input[type=radio]")];
      const checks = [...set.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
      const select = set.querySelector<HTMLSelectElement>("select");
      const button = set.querySelector<HTMLElement>(list);
      const box = set.querySelector<HTMLElement>("textarea, input[type=text]");
      const control = radios[0] ?? checks[0] ?? select ?? button ?? box;
      if (!label || !control) return [];
      const ref = `copilot-task-${i}`;
      set.setAttribute("data-copilot-task", ref);
      const required = !optional && (/\*/.test(label) || control.getAttribute("aria-required") === "true" || control.hasAttribute("required"));
      const kind = radios.length ? "radio" : checks.length ? "checkbox" : select || button ? "dropdown" : box?.tagName === "TEXTAREA" ? "textarea" : "text";
      const options = radios.length ? radios.map(labelOf) : checks.length ? checks.map(labelOf) : select ? [...select.options].map((o) => o.text.trim()) : [];
      return [{ ref, key: "", label: label.replace(/\s*\*\s*$/, ""), kind, required, options }];
    });
  }, LIST) as Promise<TaskField[]>;

/**
 * A policy to acknowledge: its one "I agree" box ticked, when the page says that means you've read
 * it. Anything else asked for (another box, a question) leaves it to you: null when it's ready.
 */
const acknowledge = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const form = document.querySelector("[data-automation-id='candidateHomeTaskModal'], [role='dialog']") ?? document.body;
    const boxes = [...form.querySelectorAll<HTMLInputElement>("input[type=checkbox]")];
    const box = boxes[0];
    const label = box ? (document.querySelector(`label[for="${CSS.escape(box.id)}"]`) ?? box.closest("label"))?.textContent?.trim() ?? "" : "";
    const others = [...form.querySelectorAll("input[type=radio], select, button[aria-haspopup='listbox'], input[required]:not([type=checkbox]), textarea[required], [aria-required='true']:not([type=checkbox])")];
    if (!box || boxes.length > 1 || others.length) return "it asks for more than an agreement";
    if (!/^i (agree|acknowledge|accept|confirm)\b/i.test(label) || !/(acknowledge|confirm|certify)\b.{0,60}\b(read|received|understand)/i.test((form as HTMLElement).innerText))
      return "its box says something else than that you've read it";
    if (!box.checked) box.click();
    return box.checked ? null : "its box couldn't be ticked";
  });

/** The choices of an open Workday list, once they've drawn. */
async function openOptions(page: Page) {
  const until = Date.now() + OPTION_WAIT_MS;
  while (Date.now() < until) {
    const handles = await page.$$(OPEN_OPTIONS);
    const labels = await Promise.all(handles.map((h) => h.evaluate((e) => (e as HTMLElement).innerText.trim())));
    if (labels.some((l) => !NOT_A_CHOICE.test(l))) return { handles, labels };
    await new Promise((r) => setTimeout(r, 300));
  }
  return { handles: [], labels: [] as string[] };
}

/** A Workday list's choices: opened, read, closed. */
async function listOptions(page: Page, field: TaskField): Promise<string[]> {
  const button = await page.$(`[data-copilot-task='${field.ref}'] ${LIST}`);
  if (!button) return field.options;
  await button.click();
  const { labels } = await openOptions(page);
  await page.keyboard.press("Escape");
  return labels.filter((l) => !NOT_A_CHOICE.test(l));
}

/** The choice that is the answer: the same words, else one containing the other. */
export function choiceFor(options: readonly string[], value: string): number {
  const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
  const want = norm(value);
  const same = options.findIndex((o) => norm(o) === want);
  if (same >= 0 || !want) return same;
  return options.findIndex((o) => norm(o) && (norm(o).includes(want) || want.includes(norm(o))));
}

/** Fills one question; false when the answer isn't among its choices. */
async function fill(page: Page, field: TaskField, value: string): Promise<boolean> {
  const set = `[data-copilot-task='${field.ref}']`;
  if (field.kind === "text" || field.kind === "textarea") return void (await page.type(`${set} textarea, ${set} input[type=text]`, value)), true;
  if (field.kind === "radio" || field.kind === "checkbox") {
    const inputs = await page.$$(`${set} input[type=${field.kind}]`);
    const wanted = field.kind === "radio" ? [value] : value.split(/\s*[;,|]\s*/);
    const picks = wanted.map((v) => choiceFor(field.options, v)).filter((i) => i >= 0);
    for (const i of picks) if (!(await inputs[i]?.evaluate((e) => (e as HTMLInputElement).checked))) await inputs[i]?.click();
    return picks.length > 0;
  }
  if (await page.$(`${set} select`)) {
    const at = choiceFor(field.options, value);
    if (at < 0) return false;
    await page.$eval(`${set} select`, (s, i) => {
      const select = s as HTMLSelectElement;
      select.selectedIndex = i;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }, at);
    return true;
  }
  await (await page.$(`${set} ${LIST}`))?.click();
  const { handles, labels } = await openOptions(page);
  const at = choiceFor(labels, value);
  if (at < 0) return void (await page.keyboard.press("Escape")), false;
  await handles[at]?.click();
  return true;
}

/**
 * Signs in and does each task on the To Do list. DRY: everything but Submit (Cancel instead).
 */
export async function doTasks(
  page: Page,
  home: string,
  account: Account,
  answer: (fields: TaskField[]) => Promise<TaskEntry[]>,
  dry = false,
): Promise<TasksResult> {
  await signIn(page, home, account);
  const left: string[] = [];
  let done = 0;
  const cancel = async (why: string): Promise<void> => {
    left.push(why);
    await (await buttons(page, "Cancel"))[0]?.click();
    await waitFor(page, (body) => /my tasks/i.test(body) && !/\bCancel\b/.test(body));
  };
  for (let round = 0; round < MAX_TASKS; round++) {
    // Those left stay on the list, in its order: the next one is after them.
    const next = (await todo(page))[left.length];
    if (!next) break;
    const before = todoCount(await text(page)) ?? 0;
    const kind = taskKind(next.title);
    if (kind === "yours") {
      left.push(`${YOURS_TO_DO}: ${next.title}`);
      continue;
    }
    await next.button.click();
    await waitFor(page, (body) => /\bSubmit\b/.test(body));
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    const problem = kind === "acknowledge" ? await acknowledge(page) : await answerAll(page, answer);
    if (problem || dry) {
      await cancel(problem ? `${YOURS_TO_DO}: ${next.title} (${problem})` : "dry run");
      continue;
    }
    await (await buttons(page, "Submit"))[0]?.click();
    await waitFor(page, (body) => /my tasks/i.test(body) && !/\bSubmit\b/.test(body));
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    const after = await countAfter(page, home, before);
    if (after === null) {
      left.push(`Submitted, but the list didn't load after: ${next.title}`);
      break;
    }
    if (after < before) done++;
    else left.push(`Still on the list after Submit: ${next.title}`);
  }
  return { done, left };
}

/** Answers the open questionnaire; why it can't be sent, or null when it's ready. */
async function answerAll(page: Page, answer: (fields: TaskField[]) => Promise<TaskEntry[]>): Promise<string | null> {
  const fields = await Promise.all((await readTask(page)).map(async (f) => (f.kind === "dropdown" && !f.options.length ? { ...f, options: await listOptions(page, f) } : f)));
  if (!fields.length) return "its questions couldn't be read";
  const entries = new Map((await answer(fields)).map((e) => [e.ref, e]));
  // A draft with an unchecked claim isn't sent; an optional question is left empty instead.
  const value = (f: TaskField) => (entries.get(f.ref)?.status === "fill" && !entries.get(f.ref)?.check ? entries.get(f.ref)?.value : null) ?? null;
  const missing = fields.filter((f) => f.required && !value(f));
  if (missing.length) return `no answer for: ${missing.map((f) => f.label).join("; ")}`;
  const unfit: string[] = [];
  for (const f of fields) {
    const v = value(f);
    if (v && !(await fill(page, f, v)) && f.required) unfit.push(f.label);
  }
  // A required answer the list doesn't have: left to you rather than sent half done.
  return unfit.length ? `not among the choices: ${unfit.join("; ")}` : null;
}
