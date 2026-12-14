import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, stopServer } from "./test-utils";

describe.sequential("/api/automation", () => {
  let server: Server;
  let baseUrl: string;
  let closeDb: () => void;
  let tempDir: string;

  beforeEach(async () => {
    ({ server, baseUrl, closeDb, tempDir } = await startServer({
      env: {
        DAILY_SEARCH_PRESET: "Daily",
        DAILY_SEARCH_HOURS: "21,3",
        GMAIL_AUTO_SYNC_MINUTES: "60",
        NTFY_URL: "https://ntfy.example.com/",
        NTFY_TOKEN: "tk_test",
      },
    }));
  });

  afterEach(async () => {
    await stopServer({ server, closeDb, tempDir });
  });

  async function getStatus() {
    const res = await fetch(`${baseUrl}/api/automation`);
    expect(res.status).toBe(200);
    return (await res.json()).data;
  }

  function patch(body: unknown) {
    return fetch(`${baseUrl}/api/automation`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  async function createSavedSearch(name: string) {
    const res = await fetch(`${baseUrl}/api/pipeline/search-presets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        config: {
          searchTerms: ["marketing intern"],
          sources: ["internshala"],
          country: "india",
          cityLocations: ["mumbai"],
          locationMode: "cities",
          proximity: null,
          workplaceTypes: ["onsite"],
          searchScope: "selected_only",
          matchStrictness: "exact_only",
          topN: 10,
          minSuitabilityScore: 70,
          runBudget: 300,
          scoringInstructions: "",
          automaticPresetId: "custom",
        },
      }),
    });
    expect(res.status).toBe(201);
  }

  it("starts with the search and sync on, alerts off, and reports what the server runs", async () => {
    expect(await getStatus()).toEqual({
      dailySearch: {
        enabled: true,
        presetName: "Daily",
        hasPreset: false,
        hoursUtc: [3, 21],
      },
      gmailAutoSync: { enabled: true, everyMinutes: 60, connected: false },
      gmailAlerts: {
        enabled: false,
        serverUrl: "https://ntfy.example.com",
        topic: expect.stringMatching(/^gmail-[a-z0-9_-]+$/),
        connected: false,
      },
      autoApply: { enabled: false, available: expect.any(Boolean) },
    });

    await createSavedSearch("Daily");
    expect((await getStatus()).dailySearch.hasPreset).toBe(true);
  });

  it("switches each job off and on independently", async () => {
    const off = await patch({ dailySearch: false });
    expect(off.status).toBe(200);
    expect((await off.json()).data).toMatchObject({
      dailySearch: { enabled: false },
      gmailAutoSync: { enabled: true },
    });

    await patch({ gmailAutoSync: false });
    await patch({ dailySearch: true });
    await patch({ gmailAlerts: true });
    await patch({ autoApply: true });
    expect(await getStatus()).toMatchObject({
      dailySearch: { enabled: true },
      gmailAutoSync: { enabled: false },
      gmailAlerts: { enabled: true },
      autoApply: { enabled: true },
    });
  });

  it("refuses a Gmail alert check without a connected Gmail", async () => {
    await patch({ gmailAlerts: true });
    const res = await fetch(`${baseUrl}/api/automation/gmail-alerts/check`, {
      method: "POST",
    });
    expect(res.status).toBe(409);
  });

  it("keeps the daily search from starting for an owner who switched it off", async () => {
    await createSavedSearch("Daily");
    await patch({ dailySearch: false });

    const { startDailySearchForOwner } = await import(
      "@server/services/daily-search/scheduler"
    );
    await expect(
      startDailySearchForOwner({ tenantId: "tenant_default", userId: null }),
    ).resolves.toBe("off");
  });

  it.each([
    {},
    { dailySearch: "no" },
    { dailySearch: true, cron: true },
    { gmailAlerts: "yes" },
  ])("rejects %j", async (body) => {
    const res = await patch(body);
    expect(res.status).toBe(400);
  });
});
