import { getRequestContext } from "@infra/request-context";
import { describe, expect, it, vi } from "vitest";

const execute = vi.hoisted(() => vi.fn());
vi.mock("../providers/service", () => ({
  executePostApplicationProviderAction: execute,
}));

import { getGmailAutoSyncMinutes, syncGmailAccounts } from "./gmail-auto-sync";

describe("syncGmailAccounts", () => {
  it("syncs each account in its own scope and keeps going after a failure", async () => {
    const scopes: unknown[] = [];
    execute.mockImplementation(async () => {
      const ctx = getRequestContext();
      scopes.push({ tenantId: ctx?.tenantId, userId: ctx?.userId });
      if (scopes.length === 1) throw new Error("invalid_grant");
      return { status: "completed" };
    });

    await syncGmailAccounts(
      [
        { tenantId: "t1", userId: "u1", accountKey: "default" },
        { tenantId: "t2", userId: null, accountKey: "work" },
      ],
      async () => true,
    );

    expect(scopes).toEqual([
      { tenantId: "t1", userId: "u1" },
      { tenantId: "t2", userId: undefined },
    ]);
    expect(execute).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provider: "gmail",
        action: "sync",
        accountKey: "work",
        syncPayload: { searchDays: 3 },
      }),
    );
  });

  it("skips accounts whose owner switched the sync off", async () => {
    execute.mockClear();
    const checked: unknown[] = [];
    await syncGmailAccounts(
      [
        { tenantId: "on", userId: "u1", accountKey: "default" },
        { tenantId: "off", userId: "u2", accountKey: "default" },
      ],
      async () => {
        const tenantId = getRequestContext()?.tenantId;
        checked.push(tenantId);
        return tenantId === "on";
      },
    );
    expect(checked).toEqual(["on", "off"]);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe("getGmailAutoSyncMinutes", () => {
  it("defaults to hourly and reports a server-off sync as null", () => {
    expect(getGmailAutoSyncMinutes({})).toBe(60);
    expect(getGmailAutoSyncMinutes({ GMAIL_AUTO_SYNC_MINUTES: "15" })).toBe(15);
    expect(getGmailAutoSyncMinutes({ GMAIL_AUTO_SYNC_MINUTES: "0" })).toBeNull();
  });
});
