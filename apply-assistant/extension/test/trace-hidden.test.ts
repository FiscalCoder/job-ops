import { describe, expect, it } from "vitest";
import { hideInTrace, secretsOf, TraceRecorder, type TraceEvent, type TraceSnapshot } from "../src/trace/recorder";

describe("a look run's emailed link stays out of the record", () => {
  it("takes the link's query values and long path pieces, not its short ones", () => {
    expect(secretsOf("https://careers.example/auth/finish/abcdefghijklmnop1234?t=zyxwvutsrqponm98&lang=en")).toEqual(["zyxwvutsrqponm98", "abcdefghijklmnop1234"]);
    expect(secretsOf("not a link")).toEqual([]);
  });

  it("hides them in every event, its data, and a saved page", async () => {
    const events: TraceEvent[] = [];
    const pages: TraceSnapshot[] = [];
    const trace = new TraceRecorder({ traceEvents: async (e) => events.push(...e), traceSnapshot: async (s) => pages.push(s) }, "job-1");
    hideInTrace(secretsOf("https://careers.example/finish?t=secret-token-0123456789"));
    trace.event("navigate", "On https://careers.example/finish?t=secret-token-0123456789: the form is here", { data: { url: "https://careers.example/finish?t=secret-token-0123456789" } });
    await trace.snapshot("held", async () => ({ url: "https://careers.example/finish?t=secret-token-0123456789", html: "<a href='?t=secret-token-0123456789'>x</a>" }));
    await trace.close();
    const all = JSON.stringify([events, pages]);
    expect(all).not.toContain("secret-token-0123456789");
    expect(events[0]?.message).toBe("On https://careers.example/finish?t=…: the form is here");
  });
});
