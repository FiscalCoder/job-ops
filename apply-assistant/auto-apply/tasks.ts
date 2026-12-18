/**
 * After a Workday application, some employers email "A Task Awaits You: Complete Questionnaire":
 * the application waits until it's done in their Candidate Home. This signs in there with the
 * account the application made, answers each task's questions as the forms are answered
 * (/plans/:jobId/page), and submits it. A required question without an answer leaves the task.
 */
import type { Page } from "puppeteer-core";
import type { InboxMessage } from "./confirm.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Older task emails were seen to already: by then the employer has moved on. */
const WITHIN_MS = 14 * DAY_MS;
const LOAD_MS = 40_000;
const SETTLE_MS = 3_000;
const MAX_TASKS = 6;

export interface WorkdayTask {
  readonly messageId: string;
  readonly jobId: string;
}

/** Task emails from a company's Workday, matched by Job Ops to a job, not handled yet. */
export function workdayTasks(items: readonly InboxMessage[], done: ReadonlySet<string>, now: Date): WorkdayTask[] {
  return items
    .filter((m) => m.fromDomain === "myworkday.com" && /a task awaits you/i.test(m.subject) && /questionnaire/i.test(m.subject))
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
  readonly kind: "text" | "textarea" | "radio";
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
const startButtons = (page: Page) => buttons(page, "Start");

async function waitFor(page: Page, test: (body: string) => boolean): Promise<boolean> {
  const until = Date.now() + LOAD_MS;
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
    // Workday lays a click catcher over its Sign In button.
    const button = (await page.$("[data-automation-id='click_filter'][aria-label='Sign In']")) ?? (await page.$("button[data-automation-id='signInSubmitButton']"));
    await button?.click();
  }
  if (!(await waitFor(page, (body) => /my tasks/i.test(body)))) throw new Error(`Couldn't sign in to ${new URL(home).host}`);
  // The task list draws a moment after its heading.
  await waitFor(page, (body) => /to do \(0\)/i.test(body) || (/to do \(\d+\)/i.test(body) && /\bStart\b/.test(body)));
}

/** The open task's questions, each control tagged so it can be found again. */
const readTask = (page: Page): Promise<TaskField[]> =>
  page.evaluate(() => {
    const optional = /responses to the following questions are optional/i.test(document.body.innerText);
    return [...document.querySelectorAll("fieldset")].flatMap((set, i) => {
      const label = set.querySelector("legend")?.textContent?.replace(/\s+/g, " ").trim() ?? "";
      const radios = [...set.querySelectorAll<HTMLInputElement>("input[type=radio]")];
      const box = set.querySelector<HTMLElement>("textarea, input[type=text]");
      const control = radios[0] ?? box;
      if (!label || !control) return [];
      const ref = `copilot-task-${i}`;
      set.setAttribute("data-copilot-task", ref);
      const required = !optional && (/\*/.test(label) || control.getAttribute("aria-required") === "true");
      const options = radios.map((r) => document.querySelector(`label[for="${r.id}"]`)?.textContent?.trim() ?? r.value);
      return [{ ref, key: "", label: label.replace(/\s*\*\s*$/, ""), kind: radios.length ? "radio" : box?.tagName === "TEXTAREA" ? "textarea" : "text", required, options }] as const;
    });
  }) as Promise<TaskField[]>;

async function fill(page: Page, field: TaskField, value: string): Promise<void> {
  const set = `[data-copilot-task='${field.ref}']`;
  if (field.kind !== "radio") return void (await page.type(`${set} textarea, ${set} input[type=text]`, value));
  const radios = await page.$$(`${set} input[type=radio]`);
  const at = field.options.findIndex((o) => o.toLowerCase() === value.toLowerCase());
  await radios[at]?.click();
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
  for (let round = 0; round < MAX_TASKS; round++) {
    const starts = await startButtons(page);
    const next = starts[left.length];
    if (!next) break;
    await next.click();
    await waitFor(page, (body) => /\bSubmit\b/.test(body));
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    const fields = await readTask(page);
    const entries = new Map((await answer(fields)).map((e) => [e.ref, e]));
    // A draft with an unchecked claim isn't sent; an optional question is left empty instead.
    const value = (f: TaskField) => (entries.get(f.ref)?.status === "fill" && !entries.get(f.ref)?.check ? entries.get(f.ref)?.value : null) ?? null;
    const missing = fields.filter((f) => f.required && !value(f));
    if (missing.length || !fields.length || dry) {
      left.push(missing.length ? `No answer for: ${missing.map((f) => f.label).join("; ")}` : fields.length ? "dry run" : "The task's questions couldn't be read");
      await (await buttons(page, "Cancel"))[0]?.click();
      await waitFor(page, (body) => /my tasks/i.test(body) && !/\bCancel\b/.test(body));
      continue;
    }
    for (const f of fields) {
      const v = value(f);
      if (v) await fill(page, f, v);
    }
    const before = starts.length;
    await (await buttons(page, "Submit"))[0]?.click();
    if (!(await waitFor(page, (body) => /my tasks/i.test(body) && !/\bSubmit\b/.test(body)))) {
      left.push("Submit didn't close the task");
      break;
    }
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    if ((await startButtons(page)).length >= before) {
      left.push("The task was still on the list after Submit");
      break;
    }
    done++;
  }
  return { done, left };
}
