import { afterEach, describe, expect, it, vi } from "vitest";
import { CLOSED, DEADLINE, MISSING, type NavPage, pastDeadline } from "../src/autopilot/nav-page";
import { readFrames } from "../src/autopilot/navigator";

/**
 * A posting page past its stated deadline: it shows "Apply By 18 December 2026" and has no
 * Apply button, but none of the closed wording. The page reads as closed in those words, so the
 * job expires on the page's own words instead of going to Claude, whose verdict is only held.
 */

const read = (over: Partial<NavPage> = {}): NavPage => ({
  url: "https://careers.acme.example/acme/job/12345",
  title: "Software Engineer | Acme",
  closed: null,
  form: false,
  login: false,
  apply: [],
  outline: "",
  text: "",
  fingerprint: "",
  embeds: [],
  ...over,
});

function pageOf(main: NavPage, ...children: NavPage[]) {
  const frame = (r: NavPage) => ({ evaluate: async () => r, childFrames: () => [] });
  const top = { ...frame(main), childFrames: () => children.map(frame) };
  return { mainFrame: () => top } as unknown as Parameters<typeof readFrames>[0];
}

const posting = (deadline: string) =>
  read({
    text: `Acme All jobs Software Engineer Location Remote Job type Full time ${deadline} We build things. Back to all jobs`,
  });

afterEach(() => vi.useRealTimers());

describe("a posting past its stated deadline", () => {
  it("with no Apply button, its past deadline is the page's closed words", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-21T03:51:00Z"), toFake: ["Date"] });
    const got = await readFrames(pageOf(posting("Apply By 18 December 2026")));
    expect(got?.info.closed).toBe("Apply By 18 December 2026");
  });

  it("an Apply button anywhere keeps the page open", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-21T03:51:00Z"), toFake: ["Date"] });
    const open = { ...posting("Apply By 18 December 2026"), apply: [{ ref: "e3", text: "Apply now" }] };
    expect((await readFrames(pageOf(open)))?.info.closed).toBeNull();
  });

  it("the existing closed words still come first", async () => {
    const got = await readFrames(pageOf({ ...posting("Apply By 18 December 2026"), closed: "job is no longer available" }));
    expect(got?.info.closed).toBe("job is no longer available");
  });

  it("a deadline still to come, or only just past, keeps it open", () => {
    const now = new Date("2026-12-21T03:51:00Z");
    expect(pastDeadline("Apply By 25 December 2026", now)).toBeNull();
    expect(pastDeadline("Apply By 20 December 2026", now)).toBeNull();
    expect(pastDeadline("Apply By 21 December 2026", now)).toBeNull();
    expect(pastDeadline("Apply by 11 December 2026. Applications close 2 January 2027", now)).toBeNull();
    expect(pastDeadline("We build things. No dates here.", now)).toBeNull();
    expect(pastDeadline("Posted 1 December 2026", now)).toBeNull();
  });

  it("wording", () => {
    const now = new Date("2026-12-21T03:51:00Z");
    for (const text of [
      "Apply By 18 December 2026",
      "Apply by: 11 Dec 2026",
      "Apply before December 18, 2026",
      "Closing date: 2026-12-18",
      "Applications close on 18th December 2026",
      "Application deadline 12/18/2026",
      "Application deadline 18/12/2026",
      "Closes on Sept 30, 2026",
    ])
      expect(pastDeadline(text, now), text).not.toBeNull();
    // 03/12/2026 may be 12 March or 3 December: past only once both are.
    expect(pastDeadline("Application deadline 03/12/2026", new Date("2026-12-04T00:00:00Z"))).toBeNull();
    expect(pastDeadline("Application deadline 03/12/2026", new Date("2026-12-06T00:00:00Z"))).not.toBeNull();
    // Not already known: this is the fallback for what the closed wording misses.
    expect(CLOSED.test("Apply By 18 December 2026")).toBe(false);
    expect(MISSING.test("Apply By 18 December 2026")).toBe(false);
    expect(DEADLINE.test("Apply now")).toBe(false);
  });
});
