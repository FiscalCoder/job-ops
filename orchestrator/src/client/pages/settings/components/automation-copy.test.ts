import { describe, expect, it } from "vitest";
import {
  dailySearchBlocker,
  describeDailySearch,
  describeGmailSync,
  formatRunTimes,
  gmailSyncBlocker,
} from "./automation-copy";

const daily = {
  enabled: true,
  presetName: "Remote+onsite v1",
  hasPreset: true,
  hoursUtc: [3, 21],
};
const gmail = { enabled: true, everyMinutes: 60, connected: true };

describe("formatRunTimes", () => {
  it("shows UTC run hours in the viewer's time zone", () => {
    expect(formatRunTimes([3, 21], "Asia/Kolkata")).toBe("2:30 AM and 8:30 AM");
    expect(formatRunTimes([0], "UTC")).toBe("12:00 AM");
    expect(formatRunTimes([1, 2, 3], "UTC")).toBe(
      "1:00 AM, 2:00 AM and 3:00 AM",
    );
    expect(formatRunTimes([])).toBe("");
  });
});

describe("blockers", () => {
  it("explains why a job can't run for this user", () => {
    expect(dailySearchBlocker(daily)).toBeNull();
    expect(dailySearchBlocker({ ...daily, presetName: null })).toMatch(
      /no daily search/,
    );
    expect(dailySearchBlocker({ ...daily, hasPreset: false })).toMatch(
      /no saved search named "Remote\+onsite v1"/,
    );
    expect(gmailSyncBlocker(gmail)).toBeNull();
    expect(gmailSyncBlocker({ ...gmail, connected: false })).toMatch(
      /Connect Gmail/,
    );
    expect(gmailSyncBlocker({ ...gmail, everyMinutes: null })).toMatch(
      /turned off/,
    );
  });
});

describe("descriptions", () => {
  it("names the saved search, the times and the interval", () => {
    expect(describeDailySearch(daily, "Asia/Kolkata")).toBe(
      'Runs your saved search "Remote+onsite v1" every day at 2:30 AM and 8:30 AM (your time), then scores what it finds.',
    );
    expect(describeGmailSync(gmail)).toMatch(/every hour/);
    expect(describeGmailSync({ ...gmail, everyMinutes: 15 })).toMatch(
      /every 15 minutes/,
    );
  });
});
