import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEAD_AFTER_MS, reviveDeadRun, type RunRecord } from "../src/unattended/keep-alive";

/** A run whose tab died is opened again; a living, finished or just-woken one is left alone. */

let saved: RunRecord | undefined;
const create = vi.fn(async () => ({}));
const remove = vi.fn(async () => undefined);
beforeEach(() => {
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async () => ({ unattendedRun: saved }),
        set: async (v: { unattendedRun: RunRecord }) => void (saved = v.unattendedRun),
      },
    },
    tabs: { create, remove },
    runtime: { getURL: (p: string) => `ext://${p}` },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const record = (age: number): RunRecord => ({ ids: "a,b", tabId: 7, beat: Date.now() - age, starts: { a: 1 } });
const now = async () => undefined;

it("reopens a dead run with the same jobs, keeping how often each was started", async () => {
  saved = record(DEAD_AFTER_MS + 1_000);
  expect(await reviveDeadRun(now)).toBe(true);
  expect(remove).toHaveBeenCalledWith(7);
  expect(create).toHaveBeenCalledWith({ url: "ext://sidepanel.html?unattended=a,b&again=1" });
  expect(saved?.starts).toEqual({ a: 1 });
});

it("leaves a living run, and one that gives a sign of life after the computer slept", async () => {
  saved = record(10_000);
  expect(await reviveDeadRun(now)).toBe(false);
  saved = record(DEAD_AFTER_MS + 1_000);
  expect(await reviveDeadRun(async () => void (saved = record(0)))).toBe(false);
  saved = undefined;
  expect(await reviveDeadRun(now)).toBe(false);
  expect(create).not.toHaveBeenCalled();
});
