/**
 * Autopilot's tab sits behind the application it fills. Chrome slows a hidden tab's timers to
 * one a second (later one a minute), may freeze or unload it, and a crash ends the run without a
 * word (seen live, 2026-12-14). So: timers come from a worker, the tab asks not to be frozen or
 * unloaded, and it leaves a sign of life that the background script checks.
 */

const RECORD = "unattendedRun";
const BEAT_MS = 20_000;
export const DEAD_AFTER_MS = 3 * 60_000;
/** A job during which autopilot died this often is held: it goes on to the next. */
export const MAX_STARTS = 2;

export interface RunRecord {
  readonly ids: string;
  readonly tabId: number | null;
  readonly beat: number;
  /** How often each job was started. */
  readonly starts: Readonly<Record<string, number>>;
}

const load = async (): Promise<RunRecord | null> =>
  ((await chrome.storage.local.get(RECORD))[RECORD] as RunRecord | undefined) ?? null;
const save = (record: RunRecord): Promise<void> => chrome.storage.local.set({ [RECORD]: record });
const clear = (): Promise<void> => chrome.storage.local.remove(RECORD);

/** Waits timed by a worker; the page's own timers again if the worker can't run. */
export function steadyTimers(worker: Worker): void {
  const native = { set: window.setTimeout.bind(window), clear: window.clearTimeout.bind(window) };
  const waiting = new Map<number, { run: () => void; ms: number }>();
  // Far above the page's own ids, so clearTimeout can tell them apart.
  let next = 1_000_000_000;
  const fire = (id: number) => {
    const timer = waiting.get(id);
    waiting.delete(id);
    timer?.run();
  };
  worker.onmessage = ({ data }: MessageEvent<number>) => fire(data);
  worker.onerror = () => {
    window.setTimeout = native.set as typeof window.setTimeout;
    for (const [id, { ms }] of waiting) native.set(() => fire(id), ms);
  };
  window.setTimeout = ((run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) => {
    const id = next++;
    waiting.set(id, { run: () => run(...args), ms });
    worker.postMessage({ id, ms });
    return id;
  }) as typeof window.setTimeout;
  window.clearTimeout = ((id?: number) => {
    if (id === undefined || !waiting.delete(id)) native.clear(id);
  }) as typeof window.clearTimeout;
}

export interface KeptAlive {
  /** Counts a start of this job; more than one means autopilot died during the one before. */
  start(jobId: string): Promise<number>;
  done(): Promise<void>;
}

/** `again`: the background script reopened this run after it died. */
export async function keepAlive(ids: string, again: boolean): Promise<KeptAlive> {
  steadyTimers(new Worker("/timer-worker.js"));
  // Chrome doesn't freeze a page holding a lock; held until the page is gone.
  void navigator.locks.request("autopilot", () => new Promise(() => {}));
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id !== undefined)
    await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => undefined);
  let record: RunRecord = {
    ids,
    tabId: tab?.id ?? null,
    beat: Date.now(),
    starts: again ? ((await load())?.starts ?? {}) : {},
  };
  await save(record);
  const beat = setInterval(() => {
    record = { ...record, beat: Date.now() };
    void save(record);
  }, BEAT_MS);
  const done = () => {
    clearInterval(beat);
    return clear();
  };
  // You closed the tab: that's a stop, not a crash.
  window.addEventListener("pagehide", () => void done());
  return {
    async start(jobId) {
      const count = (record.starts[jobId] ?? 0) + 1;
      record = { ...record, starts: { ...record.starts, [jobId]: count } };
      await save(record);
      return count;
    },
    done,
  };
}

/** Background, every minute: a run whose tab stopped giving signs of life is opened again. */
export async function reviveDeadRun(
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<boolean> {
  const dead = async () => {
    const record = await load();
    return record && Date.now() - record.beat > DEAD_AFTER_MS ? record : null;
  };
  // After the computer slept the last sign is old too: a living tab gives a new one first.
  if (!(await dead())) return false;
  await wait(BEAT_MS + 5_000);
  const record = await dead();
  if (!record) return false;
  if (record.tabId !== null) await chrome.tabs.remove(record.tabId).catch(() => undefined);
  // Closing it may still clear the record: written back after that.
  await wait(1_000);
  await save({ ...record, tabId: null, beat: Date.now() });
  await chrome.tabs.create({
    url: chrome.runtime.getURL(`sidepanel.html?unattended=${record.ids}&again=1`),
  });
  return true;
}
