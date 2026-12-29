import { errorText, type TraceApi, TraceRecorder } from "../trace/recorder";
import { tabStateOf } from "./run-tab";

/**
 * A run that couldn't start (autopilot holds it as "The form couldn't be opened or read"): why,
 * and what its tab showed then, kept in the job's trace. Some ways of failing (the tab gone before
 * the run read it, another run still on screen) throw before the run records anything, and the
 * error was only shown on screen. Never throws; only records.
 */
export async function traceNotStarted(
  api: TraceApi,
  jobId: string,
  why: string,
  tabId?: number,
): Promise<void> {
  try {
    const tab = tabId === undefined ? null : await tabStateOf(tabId).catch((error: unknown) => ({ unreadable: errorText(error) }));
    const trace = new TraceRecorder(api, jobId);
    trace.event("error", `The run couldn't start: ${why}`, { data: { tabId: tabId ?? null, tab } });
    await trace.close();
  } catch {
    // Recording only: nothing about the run depends on it.
  }
}
