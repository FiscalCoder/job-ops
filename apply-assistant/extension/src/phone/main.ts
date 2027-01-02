import { AshbyDriver, ashbyFormUrl } from "../fill/ashby-driver";
import { GenericDriver } from "../fill/generic-driver";
import { LeverDriver, leverFormUrl } from "../fill/lever-driver";
import { helpPicking, siteHelp } from "../fill/run-page";
import type { PlanEntry } from "../fill/supervisor";
import { CONFIRMATION, type FormDriver, type ResumeFile, sleep } from "../fill/trusted";
import { ApplyClient } from "../lib/api";
import { recipeHost } from "../fill/site-help";
import { phonePage } from "./page";

/**
 * Filling on the phone (Firefox with Violentmonkey), for sites that refuse the server's browser.
 * Opening a job's Lever or Ashby form fills it with the plan and tailored resume the server already
 * has. You solve the captcha and press Submit; the site's thank-you page marks the job applied.
 * Any other site (Google's and Microsoft's, which want your own account, or a form the server got
 * stuck on): a job you started from Apply Copilot's list is filled a page at a time, when you tap.
 * The script may run on every site, as a job's form can be on any: without a job started in the last
 * three hours it reads nothing and does nothing. What was worked out before is used again (answers,
 * list picks, a site's saved steps); Claude is only asked what nobody asked it yet.
 * It runs in the add-on's own world ("@inject-into content"): the site can't read the login.
 */

declare const __SERVER__: string;
declare function GM_getValue<T>(key: string, fallback: T): T;
declare function GM_setValue(key: string, value: unknown): void;
declare function GM_xmlhttpRequest(details: {
  method: string;
  url: string;
  headers: Record<string, string>;
  data?: string;
  responseType?: "arraybuffer";
  timeout: number;
  onload(r: { status: number; responseText?: string; response: unknown; responseHeaders: string }): void;
  onerror(): void;
  ontimeout(): void;
}): void;

interface Sending {
  /** Every copy of this posting in the list (it can be there under two company names). */
  readonly jobIds: readonly string[];
  readonly posting: string;
  readonly at: number;
}
interface QueuedJob {
  readonly jobId: string;
  readonly employer: string;
  readonly target: { readonly postingUrl?: string | null };
}

/** The job you tapped in the list ("On your phone"). */
interface Started {
  readonly jobId: string;
  readonly name: string;
  readonly at: number;
}

/** A page's answers may need Claude. */
const REQUEST_MS = 180_000;
/** After this a thank-you page is about something else. */
const SENDING_MS = 3 * 60 * 60_000;
/** Lever reads the resume and writes fields from it: what it writes is put right after. */
const RESUME_READ_MS = 5_000;
const WATCH_MS = 1_500;
/** Refused by the site's check: said, and never filled again by itself (that looked like a loop). */
const REFUSED = /error verifying your application|flagged as possible spam|problem verifying this submission/i;

class NeedsLogin extends Error {}

function send(route: string, body?: unknown, file = false): Promise<{ response: unknown; text: string; headers: string }> {
  return new Promise((resolve, reject) =>
    GM_xmlhttpRequest({
      method: body === undefined ? "GET" : "POST",
      url: `${__SERVER__}${route}`,
      headers: { authorization: `Bearer ${GM_getValue("token", "")}`, "content-type": "application/json" },
      ...(body === undefined ? {} : { data: JSON.stringify(body) }),
      ...(file ? { responseType: "arraybuffer" as const } : {}),
      timeout: REQUEST_MS,
      onload: (r) => {
        if (r.status === 401) return reject(new NeedsLogin());
        if (r.status >= 400) return reject(new Error(file ? `the server answered ${r.status}` : messageOf(r.responseText, r.status)));
        resolve({ response: r.response, text: file ? "" : (r.responseText ?? ""), headers: r.responseHeaders });
      },
      onerror: () => reject(new Error("the server can't be reached")),
      ontimeout: () => reject(new Error("the server didn't answer")),
    }),
  );
}
const messageOf = (text: string | undefined, status: number): string => {
  try {
    return (JSON.parse(text ?? "") as { error?: { message?: string } }).error?.message ?? `the server answered ${status}`;
  } catch {
    return `the server answered ${status}`;
  }
};
const api = async <T>(route: string, body?: unknown): Promise<T> => (JSON.parse((await send(route, body)).text) as { data: T }).data;

/** The run's own client, through the add-on (the page may not call the server itself). */
const client = new ApplyClient("", null, async (route, init) =>
  new Response((await send(String(route), init?.body ? JSON.parse(String(init.body)) : undefined)).text),
);

async function resumeOf(jobId: string): Promise<ResumeFile> {
  const { response, headers } = await send(`/jobs/${encodeURIComponent(jobId)}/resume.pdf`, undefined, true);
  const bytes = new Uint8Array(response as ArrayBuffer);
  let text = "";
  for (let i = 0; i < bytes.length; i += 8_192) text += String.fromCharCode(...bytes.subarray(i, i + 8_192));
  return { base64: btoa(text), name: /filename="([^"]+)"/.exec(headers)?.[1] ?? "Resume.pdf" };
}

const REFUSAL = "The site refused this application, so nothing was sent.";

/** A line at the bottom of the page; a tap folds it away. */
function tell(text: string, again?: () => void, label = "Fill again", stop?: () => void): void {
  document.getElementById("ac-phone")?.remove();
  const box = document.createElement("div");
  box.id = "ac-phone";
  box.setAttribute("role", "status");
  box.style.cssText =
    "position:fixed;left:8px;right:8px;bottom:8px;z-index:2147483646;background:#1b1f24;color:#fff;font:15px/1.4 system-ui,sans-serif;padding:10px 14px;border-radius:10px;white-space:pre-line";
  box.textContent = text;
  box.addEventListener("click", () => box.remove());
  for (const [words, act] of [[label, again], ["Stop for this job", stop]] as const) {
    if (!act) continue;
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = words;
    button.style.cssText = "margin:8px 8px 0 0;padding:8px 14px;font:inherit";
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      act();
    });
    box.append(button);
  }
  document.body.append(box);
}

/** "/sarvam/3311…/application" → "3311…": what both sites name a posting by. */
const postingOf = (url: string): string => /[0-9a-f]{8}-[0-9a-f-]{27}/i.exec(new URL(url).pathname)?.[0]?.toLowerCase() ?? "";

async function jobsHere(): Promise<QueuedJob[]> {
  const posting = postingOf(location.href);
  if (!posting) return [];
  return (await api<QueuedJob[]>("/queue")).filter((j) => j.target.postingUrl && postingOf(j.target.postingUrl) === posting);
}

/** Fills what has an answer; what's left for you, and how many went in. */
async function fillAll(driver: FormDriver, entries: readonly PlanEntry[], resume: ResumeFile, jobId: string): Promise<{ left: string[]; said: string }> {
  const files = entries.filter((e) => e.type === "file" && e.status === "fill");
  const fields = entries.filter((e) => e.type !== "file" && e.status === "fill" && e.value !== null);
  const failed = new Map<string, string>();
  const put = async (entry: PlanEntry): Promise<void> => {
    const filled = await driver.fill(entry, entry.type === "file" ? "resume" : entry.value, resume);
    const done = filled.ok ? filled : ((await driver.rescue?.(entry, entry.value, filled.reason).catch(() => null)) ?? filled);
    if (done.ok && done.chose !== undefined)
      void client.settled(jobId, { ref: entry.ref, label: entry.label, planned: entry.value, value: done.chose }).catch(() => {});
    if (done.ok) failed.delete(entry.ref);
    else failed.set(entry.ref, `${entry.label.slice(0, 60)}: ${done.reason}`);
  };
  for (const entry of files) await put(entry);
  if (files.length && isLever) await sleep(RESUME_READ_MS);
  for (const entry of fields) await put(entry);
  // What the site emptied meanwhile goes in once more.
  for (const entry of fields) if (!failed.has(entry.ref) && !(await driver.readBack(entry))) await put(entry);
  const open = entries.filter((e) => e.required && e.status === "needs-you").map((e) => e.label.slice(0, 60));
  const left = [...failed.values(), ...open];
  const all = files.length + fields.length;
  return { left, said: `${all - failed.size} of ${all} filled.${left.length ? `\nYours to do:\n- ${left.join("\n- ")}` : ""}` };
}

const isLever = /(^|\.)lever\.co$/.test(location.hostname);

async function fillHere(): Promise<void> {
  const jobs = await jobsHere();
  const job = jobs[0];
  if (!job) return tell("Apply Copilot: this job isn't in your ready list, so nothing was filled.");
  const form = isLever ? leverFormUrl(location.href) : ashbyFormUrl(location.href);
  if (new URL(form).pathname.replace(/\/$/, "") !== location.pathname.replace(/\/$/, "")) return location.assign(form);
  tell(`Filling for ${job.employer}…`);
  const [{ entries }, resume] = await Promise.all([
    api<{ entries: PlanEntry[] }>(`/plans/${encodeURIComponent(job.jobId)}`),
    resumeOf(job.jobId),
  ]);
  const driver: FormDriver | null = isLever ? await LeverDriver.attach(phonePage) : await AshbyDriver.attach(phonePage);
  if (!driver) return tell("Apply Copilot: the form didn't show. Reload the page to try again.");

  const { said } = await fillAll(driver, entries, resume, job.jobId);
  const sending: Sending = { jobIds: jobs.map((j) => j.jobId), posting: postingOf(location.href), at: Date.now() };
  GM_setValue("sending", sending);
  tell(`${job.employer}: ${said}\nCheck it, then press Submit.`, () => void run(fillHere));
  await watchForThanks(sending, CONFIRMATION.test(document.body.innerText));
}

/** A site with your own account: offered on each page, filled only when you tap. */
async function offerHere(job: Started): Promise<void> {
  let filled = false;
  let stopped = false;
  let thanked = CONFIRMATION.test(document.body.innerText);
  const fill = async (): Promise<void> => {
    tell(`${job.name}: reading this page…`);
    const driver = await GenericDriver.attach(phonePage);
    if (!driver) return offer("No form on this page yet. Open the application form, then tap.");
    // shortcut: one entry per job and degree isn't added (run-page.ts does): yours, until a site asks for it here.
    const [{ entries }, resume] = await Promise.all([
      driver.readPage().then((page) => api<{ entries: PlanEntry[] }>(`/plans/${encodeURIComponent(job.jobId)}/page`, page)),
      resumeOf(job.jobId),
    ]);
    filled = true;
    helpPicking(driver, client, job.jobId);
    // A site's saved steps, but no new ones from Claude: what they can't set is quicker by hand.
    // How they went here isn't counted: this stand-in browser can do less than the server's.
    const help = await siteHelp(client, job.jobId, recipeHost(location.href));
    driver.help = { ...help, act: async () => [], record: async () => {}, recordWidget: async () => {} };
    offer(`${(await fillAll(driver, entries, resume, job.jobId)).said}\nCheck it, then go on yourself. On the next page, tap again.`);
  };
  const offer = (text: string): void => tell(`${job.name}\n${text}`, () => void run(fill), "Fill this page", stop);
  const stop = (): void => {
    stopped = true;
    GM_setValue("started", null);
    document.getElementById("ac-phone")?.remove();
  };
  for (let path = ""; !stopped; await sleep(WATCH_MS)) {
    if (path !== location.pathname) {
      path = location.pathname;
      offer("Sign in if it asks, and open the application form.");
    }
    const thanks = CONFIRMATION.test(document.body.innerText.replace(document.getElementById("ac-phone")?.innerText ?? "", ""));
    if (thanks && filled && !thanked) break;
    thanked = thanks;
  }
  if (stopped) return;
  await api(`/kit/${encodeURIComponent(job.jobId)}/outcome`, { outcome: "applied" });
  GM_setValue("started", null);
  tell("Sent. Marked as applied in Job Ops.");
}

/** The site's own thank-you, on this page (Ashby) or the one after it (Lever). */
async function watchForThanks(sending: Sending, saidBefore: boolean): Promise<void> {
  if (saidBefore) return;
  let refused = false;
  while (!CONFIRMATION.test(document.body.innerText)) {
    if (!refused && REFUSED.test(document.body.innerText)) {
      refused = true;
      tell(REFUSAL);
    }
    await sleep(WATCH_MS);
  }
  for (const jobId of sending.jobIds) await api(`/kit/${encodeURIComponent(jobId)}/outcome`, { outcome: "applied" });
  GM_setValue("sending", null);
  tell("Sent. Marked as applied in Job Ops.");
}

async function run(what: () => Promise<void>): Promise<void> {
  try {
    await what();
  } catch (error) {
    tell(
      error instanceof NeedsLogin
        ? `Apply Copilot: open ${__SERVER__} in this browser and sign in, then reload this page.`
        : `Apply Copilot: ${error instanceof Error ? error.message : String(error)}.`,
      () => void run(what),
    );
  }
}

/** Signed in on the server's own page: this script uses that login, so it never asks for a password. */
async function takeLogin(): Promise<void> {
  document.addEventListener("click", (event) => {
    const link = (event.target as Element).closest<HTMLElement>("a[data-phone-job]");
    if (link) GM_setValue("started", { jobId: link.dataset.phoneJob ?? "", name: link.dataset.name ?? "", at: Date.now() } satisfies Started);
  });
  for (;;) {
    const token = localStorage.getItem("apply-assistant.token") ?? "";
    if (token && token !== GM_getValue("token", "")) {
      GM_setValue("token", token);
      tell("This phone can fill your applications now.");
    }
    await sleep(WATCH_MS);
  }
}

const sending = GM_getValue<Sending | null>("sending", null);
const onForm = document.querySelector("form#application-form, [data-field-path]") !== null;
if (location.origin === new URL(__SERVER__).origin) void takeLogin();
else if (!isLever && !/(^|\.)ashbyhq\.com$/.test(location.hostname)) {
  const started = GM_getValue<Started | null>("started", null);
  if (started && Date.now() - started.at < SENDING_MS) void run(() => offerHere(started));
} else if (sending && !onForm && Date.now() - sending.at < SENDING_MS && postingOf(location.href) === sending.posting && CONFIRMATION.test(document.body.innerText))
  void run(() => watchForThanks(sending, false));
else if (REFUSED.test(document.body.innerText)) tell(REFUSAL, () => void run(fillHere));
else void run(fillHere);
