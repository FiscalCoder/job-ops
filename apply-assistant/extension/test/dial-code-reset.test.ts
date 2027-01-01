import { describe, expect, it } from "vitest";
import { RunController } from "../src/fill/controller";
import { onlyDialCode } from "../src/fill/dial-code";

/**
 * A phone box that keeps its dial code ("+91 ") was filled, then the phone widget's own country
 * list was picked (a field that had failed, tried again once Claude's read came back): the box went
 * back to "+91 ", never read empty, and the page was sent without a number. At review it's now
 * filled once more and told as empty again.
 */

function reviewing(shown: Record<string, string>) {
  const events: [string, string][] = [];
  const restarted: string[][] = [];
  const step = (seq: number, label: string, ref: string, value: string) => ({
    seq, state: "done", value, entry: { label, ref, type: "text", value },
  });
  const run = Object.assign(Object.create(RunController.prototype), {
    rechecked: false,
    savedAway: new Set<string>(),
    state: {
      steps: [
        step(1, "Example Name", "#name", "Example Person"),
        step(2, "Phone", "[name='phone']", "+91 98765 43210"),
        step(3, "Example Calling Code", "#code", "+91 IN"),
      ],
      cursor: 0,
      paused: false,
    },
    driver: {
      readBack: async (entry: { ref: string }) => shown[entry.ref] ?? "",
      invalid: async () => null,
    },
    trace: { event: (kind: string, message: string) => events.push([kind, message]) },
    logFinishedSteps: async () => {},
    restartWith: (entries: { label: string }[]) => restarted.push(entries.map((e) => e.label)),
  });
  return {
    recheck: () => run.recheck() as Promise<boolean>,
    emptied: () => run.emptiedFields() as Promise<string[]>,
    events,
    restarted,
  };
}

describe("a phone box left with only its dial code", () => {
  it("is filled once more at review and told as empty again", async () => {
    const run = reviewing({ "#name": "Example Person", "[name='phone']": "+91 ", "#code": "+91" });
    expect(await run.emptied()).toEqual(["Phone is empty again: check it on the page"]);
    expect(await run.recheck()).toBe(true);
    expect(run.restarted).toEqual([["Phone"]]);
    expect(run.events[0]?.[1]).toContain("Phone (only its dial code is left: the number was reset)");
  });

  it("changes nothing while the number is there", async () => {
    const run = reviewing({ "#name": "Example Person", "[name='phone']": "+91 98765 43210", "#code": "+91" });
    expect(await run.emptied()).toEqual([]);
    expect(await run.recheck()).toBe(false);
    expect(run.restarted).toEqual([]);
  });

  it("reads only a dial code where a number was filled", () => {
    expect(onlyDialCode("+91 ", "+91 98765 43210")).toBe(true);
    expect(onlyDialCode("+1", "(555) 010-0123")).toBe(true);
    expect(onlyDialCode("(+44) ", "07700 900123")).toBe(true);
    // A calling-code picker shows its code, and that is what it was given.
    expect(onlyDialCode("+91", "+91 IN")).toBe(false);
    expect(onlyDialCode("+91 98765 43210", "+91 98765 43210")).toBe(false);
    expect(onlyDialCode("12", "123456789")).toBe(false);
    expect(onlyDialCode("+91", null)).toBe(false);
    expect(onlyDialCode("+91", ["+91 98765 43210"])).toBe(false);
  });
});
