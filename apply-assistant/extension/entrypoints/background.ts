import { listenForLinkedInApplies } from "../src/capture/listen";
import { ApplyClient } from "../src/lib/api";
import {
  loadFailures,
  loadSettings,
  saveFailures,
  saveLastRun,
} from "../src/lib/settings";
import { type RunSummary, runLookups } from "../src/lib/worker";
import { listenForApplicationTabs } from "../src/track/listen";
import { listenForManualApplications } from "../src/track/manual-capture";
import { reviveDeadRun } from "../src/unattended/keep-alive";

/** Lookups every 30 minutes while Chrome is open, and on demand from the side panel. */

const ALARM = "lookups";
const AUTOPILOT_ALARM = "autopilot-alive";
const EVERY_MINUTES = 30;
const PAUSE_MS = 400;

let running: Promise<RunSummary | null> | null = null;

async function runOnce(onlyJobId?: string): Promise<RunSummary | null> {
  const settings = await loadSettings();
  if (!settings.token) return null;
  const failures = await loadFailures();
  const summary = await runLookups({
    client: new ApplyClient(settings.serverUrl, settings.token),
    fetch: (...args) => fetch(...args),
    pause: () => new Promise((r) => setTimeout(r, PAUSE_MS)),
    now: () => new Date(),
    recentFailures: failures,
    ...(onlyJobId === undefined ? {} : { onlyJobId }),
  });
  await saveFailures(failures);
  // One job's lookups aren't a pass over the queue: the last pass's summary stays.
  if (onlyJobId === undefined) await saveLastRun(summary);
  return summary;
}

/** One pass at a time; a second request while running gets the same result. */
function runNow(): Promise<RunSummary | null> {
  running ??= runOnce().finally(() => {
    running = null;
  });
  return running;
}

/** One more pass after any running one: it started before the change (a captured apply link). */
function runAfterCurrent(): void {
  void (running ?? Promise.resolve(null)).catch(() => null).then(runNow);
}

export default defineBackground(() => {
  listenForLinkedInApplies(runAfterCurrent);
  listenForApplicationTabs();
  listenForManualApplications();
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch(() => {});
  chrome.alarms.create(ALARM, {
    periodInMinutes: EVERY_MINUTES,
    delayInMinutes: 1,
  });
  chrome.alarms.create(AUTOPILOT_ALARM, { periodInMinutes: 1 });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === ALARM) void runNow();
    if (alarm.name === AUTOPILOT_ALARM) void reviveDeadRun();
  });
  chrome.runtime.onMessage.addListener(
    (message: { type?: string; jobId?: string }, _sender, reply) => {
      if (message?.type !== "run-lookups") return false;
      // One job's lookups run beside a pass rather than waiting for the whole queue.
      const run =
        typeof message.jobId === "string" ? runOnce(message.jobId) : runNow();
      run.then(reply, (error: unknown) => reply({ error: String(error) }));
      return true;
    },
  );
});
