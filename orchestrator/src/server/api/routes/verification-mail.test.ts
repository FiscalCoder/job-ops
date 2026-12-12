import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { findMock, tokenMock } = vi.hoisted(() => ({
  findMock: vi.fn(),
  tokenMock: vi.fn(),
}));
vi.mock(
  "@server/services/post-application/ingestion/verification-mail",
  () => ({ findVerification: findMock }),
);
vi.mock(
  "@server/services/post-application/ingestion/gmail-alerts",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@server/services/post-application/ingestion/gmail-alerts")
    >()),
    gmailAccessToken: tokenMock,
  }),
);

import { startServer, stopServer } from "./test-utils";

describe.sequential("POST /api/verification-mail", () => {
  let server: Server;
  let baseUrl: string;
  let closeDb: () => void;
  let tempDir: string;
  beforeEach(async () => {
    vi.clearAllMocks();
    tokenMock.mockResolvedValue("token");
    ({ server, baseUrl, closeDb, tempDir } = await startServer());
  });
  afterEach(async () => {
    await stopServer({ server, closeDb, tempDir });
  });
  const post = (body: unknown) =>
    fetch(`${baseUrl}/api/verification-mail`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const site = { host: "itron.wd5.myworkdayjobs.com", employer: "Itron" };

  it("returns the code, never looking further back than 15 minutes", async () => {
    findMock.mockResolvedValue({ code: "123456", link: null });
    const res = await post({ ...site, since: "2020-01-01T00:00:00.000Z" });
    expect((await res.json()).data).toEqual({ code: "123456", link: null });
    const since = findMock.mock.calls[0]?.[2] as Date;
    expect(Date.now() - since.getTime()).toBeLessThan(16 * 60_000);
  });

  it("says nothing arrived, refuses a bad request, and reports Gmail failing", async () => {
    findMock.mockResolvedValue(null);
    const since = new Date().toISOString();
    expect((await (await post({ ...site, since })).json()).data).toEqual({
      code: null,
      link: null,
    });
    expect((await post({ host: "x" })).status).toBe(400);
    tokenMock.mockRejectedValue(new Error("not connected"));
    expect((await post({ ...site, since })).status).toBe(503);
  });
});
