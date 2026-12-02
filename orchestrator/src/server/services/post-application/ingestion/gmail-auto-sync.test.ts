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
      async () => undefined,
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
      async () => undefined,
    );
    expect(checked).toEqual(["on", "off"]);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

it("sends each account's alerts in its own scope, even after a failed or skipped sync", async () => {
  execute.mockReset();
  execute.mockRejectedValueOnce(new Error("invalid_grant"));
  const alerted: unknown[] = [];
  await syncGmailAccounts(
    [
      { tenantId: "t1", userId: "u1", accountKey: "default" },
      { tenantId: "t2", userId: "u2", accountKey: "work" },
    ],
    async () => getRequestContext()?.tenantId === "t1",
    async (accountKey) => {
      alerted.push([getRequestContext()?.userId, accountKey]);
      if (accountKey === "default") throw new Error("ntfy down");
    },
  );
  expect(execute).toHaveBeenCalledTimes(1);
  expect(alerted).toEqual([
    ["u1", "default"],
    ["u2", "work"],
  ]);
});

it("pushes each account's interviews in its own scope, even after its alerts failed", async () => {
  execute.mockReset();
  const pushed: unknown[] = [];
  await syncGmailAccounts(
    [
      { tenantId: "t1", userId: "u1", accountKey: "default" },
      { tenantId: "t2", userId: "u2", accountKey: "work" },
    ],
    async () => true,
    async () => {
      throw new Error("ntfy down");
    },
    async () => {
      pushed.push(getRequestContext()?.userId);
      if (pushed.length === 1) throw new Error("intast down");
    },
  );
  expect(pushed).toEqual(["u1", "u2"]);
});

describe("getGmailAutoSyncMinutes", () => {
  it("defaults to hourly and reports a server-off sync as null", () => {
    expect(getGmailAutoSyncMinutes({})).toBe(60);
    expect(getGmailAutoSyncMinutes({ GMAIL_AUTO_SYNC_MINUTES: "15" })).toBe(15);
    expect(getGmailAutoSyncMinutes({ GMAIL_AUTO_SYNC_MINUTES: "0" })).toBeNull();
  });
});
