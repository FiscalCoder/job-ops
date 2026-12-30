// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { RunController } from "../src/fill/controller";
import { GenericDriver } from "../src/fill/generic-driver";
import { helpPicking, takeDecline } from "../src/fill/run-page";
import { ApiError, type ApplyClient } from "../src/lib/api";

/**
 * A list whose choices are only kinds of the thing asked about (kinds of condition, none of
 * them "no"): Claude, shown them, says none is your answer. On an optional field the run used
 * to go on with the generic filler, saved steps, a close read, a refill and a takeover, each
 * finding the same list, before leaving it empty.
 */

const CHOICES = ["Kind A (Placeholderland)", "Kind B (Placeholderland)", "Kind C (Placeholderland)"];

function clientRejecting(error: unknown): ApplyClient {
  return {
    choose: vi.fn(async () => {
      throw error;
    }),
    rememberedPick: vi.fn(async () => ({ value: null })),
    searchTerms: vi.fn(async () => ({ terms: [] })),
  } as unknown as ApplyClient;
}

const noAnswer = () =>
  new ApiError(422, "NO_ANSWER", "Claude had no answer: the list only names kinds, none is a no");

function driverWith(client: ApplyClient): GenericDriver {
  const driver = Object.create(GenericDriver.prototype) as GenericDriver;
  helpPicking(driver, client, "job-1");
  return driver;
}

describe("Claude's pick among a list's choices", () => {
  it("remembers, once, that Claude saw the choices and said none is your answer", async () => {
    const driver = driverWith(clientRejecting(noAnswer()));
    expect(await driver.chooser?.("Field x9", "No, none", CHOICES)).toBeNull();
    expect(takeDecline(driver)).toEqual({
      label: "Field x9",
      choices: 3,
      why: "Claude had no answer: the list only names kinds, none is a no",
    });
    expect(takeDecline(driver)).toBeNull();
  });

  it("a failed call, a refusal or a choice the list doesn't have is no decline", async () => {
    for (const error of [
      new Error("network down"),
      new ApiError(422, "NO_ANSWER", "Claude declined to answer this"),
      new ApiError(422, "NO_ANSWER", "Claude suggested a choice the form doesn't have (Kind Z)"),
      new ApiError(409, "NOT_PLANNABLE", "Claude had no answer: off"),
    ]) {
      const driver = driverWith(clientRejecting(error));
      expect(await driver.chooser?.("Field x9", "No, none", CHOICES)).toBeNull();
      expect(takeDecline(driver)).toBeNull();
    }
  });

  it("a pick is returned as before, with no decline", async () => {
    const client = {
      choose: vi.fn(async () => ({ value: "Kind B (Placeholderland)", why: "fits" })),
    } as unknown as ApplyClient;
    const driver = driverWith(client);
    expect(await driver.chooser?.("Field x9", "B", CHOICES)).toBe("Kind B (Placeholderland)");
    expect(takeDecline(driver)).toBeNull();
  });
});

describe("a field whose list Claude declined", () => {
  const reason = 'No result matching "No, none" was kept';

  function controller(opts: { required: boolean; declines: boolean }) {
    const client = opts.declines
      ? clientRejecting(noAnswer())
      : clientRejecting(new Error("network down"));
    const driver = Object.assign(driverWith(client), {
      async fill(this: GenericDriver) {
        await this.chooser?.("Field x9", "No, none", CHOICES);
        return { ok: false as const, reason };
      },
      rescue: vi.fn(async () => null),
      problems: async () => [],
      readBack: async () => "",
    });
    const step = {
      seq: 7,
      value: "No, none",
      entry: { ref: "#field-x9", label: "Field x9", type: "select", required: opts.required },
    };
    const events: Array<[string, string, unknown]> = [];
    const parts = {
      genericTry: vi.fn(async () => null),
      readCloselyFrom: vi.fn(() => false),
      escalate: vi.fn(() => true),
      apply: vi.fn(),
    };
    const run = Object.assign(Object.create(RunController.prototype), {
      busy: false,
      tabClosed: false,
      closed: false,
      unattended: {},
      stillEmpty: new Set<number>(),
      pageStep: "Voluntary",
      state: { paused: false, steps: [step] },
      job: { jobId: "job-1" },
      trace: { event: (kind: string, message: string, extra: unknown) => events.push([kind, message, extra]) },
      driver,
      client,
      movedTo: async () => null,
      emit: () => {},
      clearCookieBanner: async () => {},
      onAllowedSite: async () => true,
      mark: async () => {},
      snapshot: async () => {},
      traceFailure: async () => {},
      alreadyRight: async () => null,
      leftBehind: () => false,
      loop: () => {},
      nextPage: vi.fn(),
      ...parts,
    });
    return { run, step, driver, events, ...parts };
  }

  it("optional: left empty with no other filler, saved steps, close read or takeover", async () => {
    const { run, step, driver, events, genericTry, readCloselyFrom, escalate, apply } = controller({
      required: false,
      declines: true,
    });
    await run.fill(step);
    expect(genericTry).not.toHaveBeenCalled();
    expect(driver.rescue).not.toHaveBeenCalled();
    expect(readCloselyFrom).not.toHaveBeenCalled();
    expect(escalate).not.toHaveBeenCalled();
    expect(apply).toHaveBeenCalledWith({ type: "fill-failed", reason });
    expect(run.stillEmpty.has(7)).toBe(true);
    const decision = events.find(([kind]) => kind === "decision");
    expect(decision?.[1]).toContain("Claude saw the 3 choice(s) found and none is your answer");
    expect(decision?.[2]).toMatchObject({ stepSeq: 7, data: { choices: 3, takeover: "skipped" } });
  });

  it("required: every way is tried as before", async () => {
    const { run, step, driver, events, genericTry, readCloselyFrom, escalate } = controller({
      required: true,
      declines: true,
    });
    await run.fill(step);
    expect(genericTry).toHaveBeenCalledOnce();
    expect(driver.rescue).toHaveBeenCalledOnce();
    expect(readCloselyFrom).toHaveBeenCalledOnce();
    expect(escalate).toHaveBeenCalledWith(step, reason);
    expect(events.some(([kind]) => kind === "decision")).toBe(false);
  });

  it("optional, but Claude couldn't be asked: every way is tried as before", async () => {
    const { run, step, driver, genericTry, readCloselyFrom, escalate } = controller({
      required: false,
      declines: false,
    });
    await run.fill(step);
    expect(genericTry).toHaveBeenCalledOnce();
    expect(driver.rescue).toHaveBeenCalledOnce();
    expect(readCloselyFrom).toHaveBeenCalledOnce();
    expect(escalate).toHaveBeenCalledWith(step, reason);
  });

  it("a decline left over from another field doesn't count for this one", async () => {
    const { run, step, driver, genericTry, escalate } = controller({ required: false, declines: true });
    await driver.chooser?.("Other field", "x", CHOICES);
    driver.fill = async () => ({ ok: false as const, reason });
    await run.fill(step);
    expect(genericTry).toHaveBeenCalledOnce();
    expect(escalate).toHaveBeenCalledOnce();
  });
});
