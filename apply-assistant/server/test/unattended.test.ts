import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/http/app.js";
import { type JobOpsApi, JobOpsError } from "../src/jobops/client.js";
import { openStore } from "../src/store/db.js";
import { runAsUser } from "../src/store/owner.js";
import {
  createSiteAccountsRepo,
  linkMark,
  loadAccountKey,
  newPassword,
} from "../src/store/site-accounts-repo.js";
import { fakeDesignResume } from "./fixtures/fake-resume.js";

let close: (() => void) | undefined;
afterEach(() => close?.());

async function start() {
  const asked: unknown[] = [];
  const jobOps = {
    me: async (token: string) => ({ id: token, username: token }),
    getJob: async (token: string, id: string) => {
      if (token !== "u1") throw new JobOpsError(404, "NOT_FOUND", "Job not found");
      return { id, employer: "Itron" };
    },
    getDesignResume: async () => fakeDesignResume,
    listJobs: async () => ({ jobs: [], total: 0, revision: "r" }),
    findVerification: async (_token: string, ask: unknown) => {
      asked.push(ask);
      return (ask as { older?: boolean }).older ? { code: null, link: `https://${HOST}/en-US/Careers/activate/old` } : { code: "481920", link: null };
    },
  } as unknown as JobOpsApi;
  const db = openStore(":memory:");
  const server = createApp({ jobOps, db, authCacheSeconds: 60 }).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  close = () => server.close();
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, url: string, body?: unknown, token = "u1") => {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: ((await res.json()) as { data?: never }).data };
  };
  return { call, db, asked };
}

const HOST = "itron.wd5.myworkdayjobs.com";

describe("accounts on application sites", () => {
  it("makes one per site, keeps it, and stores its password sealed", async () => {
    const { call, db } = await start();
    const first = await call("POST", "/jobs/j1/account", { host: HOST });
    expect(first.data).toMatchObject({ host: HOST, email: "test@example.com", ready: false });
    const { password } = first.data as unknown as { password: string };
    await call("POST", "/jobs/j1/account/ready", { host: HOST });
    expect((await call("POST", "/jobs/j2/account", { host: HOST })).data).toMatchObject({ password, ready: true });
    expect(JSON.stringify(db.prepare("select * from site_accounts").all())).not.toContain(password);
    expect(JSON.stringify(db.prepare("select * from trace_events").all())).not.toContain(password);
    expect(JSON.stringify((await call("GET", "/site-accounts")).data)).not.toContain(password);
  });

  it("comes with your name, phone and country, for a sign-up that asks (SuccessFactors)", async () => {
    const { call } = await start();
    for (const [key, value] of [["identity.first_name", "Testy"], ["identity.last_name", "T"], ["location.current_country", "India"]])
      await call("PUT", `/answer-bank/${key}`, { value });
    expect((await call("POST", "/jobs/j1/account", { host: HOST })).data).toMatchObject({ firstName: "Testy", lastName: "T", country: "India", phone: fakeDesignResume.basics.phone });
  });

  it("a new password replaces the one the site refused, also sealed, and the account signs in again before it counts", async () => {
    const { call, db } = await start();
    expect((await call("POST", "/jobs/j1/account/renew", { host: HOST })).status).toBe(404);
    const { password: old } = (await call("POST", "/jobs/j1/account", { host: HOST })).data as unknown as { password: string };
    await call("POST", "/jobs/j1/account/ready", { host: HOST });
    const renewed = (await call("POST", "/jobs/j1/account/renew", { host: HOST })).data as unknown as { password: string; ready: boolean };
    expect(renewed).toMatchObject({ host: HOST, ready: false });
    expect(renewed.password).not.toBe(old);
    expect((await call("POST", "/jobs/j2/account", { host: HOST })).data).toMatchObject({ password: renewed.password });
    expect(JSON.stringify(db.prepare("select * from site_accounts").all())).not.toContain(renewed.password);
    expect(JSON.stringify(db.prepare("select * from trace_events").all())).not.toContain(renewed.password);
  });

  it("refuses job boards, and another user's job", async () => {
    const { call } = await start();
    expect((await call("POST", "/jobs/j1/account", { host: "www.linkedin.com" })).status).toBe(400);
    expect((await call("POST", "/jobs/j1/account", { host: HOST }, "u2")).status).toBe(404);
  });

  it("a sealed password opens only for its own user, site and key", () => {
    const db = openStore(":memory:");
    const key = randomBytes(32);
    const made = runAsUser("u1", () => createSiteAccountsRepo(db, key).forSite(HOST, "a@b.c"));
    expect(runAsUser("u1", () => createSiteAccountsRepo(db, key).get(HOST))?.password).toBe(made.password);
    db.exec("update site_accounts set user_id = 'u2'");
    expect(() => runAsUser("u2", () => createSiteAccountsRepo(db, key).get(HOST))).toThrow();
  });

  it("keeps its key across restarts, and makes passwords sites accept", () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), "key-")), ".account-key");
    expect(loadAccountKey(file).equals(loadAccountKey(file))).toBe(true);
    for (let i = 0; i < 200; i++) {
      const password = newPassword();
      expect(password).toMatch(/^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[!@#$%]).{16}$/);
      expect(password).not.toMatch(/(.)\1\1/);
    }
  });
});

it("passes the emailed code on without writing it down", async () => {
  const { call, db, asked } = await start();
  const since = new Date().toISOString();
  expect((await call("POST", "/jobs/j1/verification", { host: HOST, since })).data).toEqual({ code: "481920", link: null });
  expect(asked).toEqual([{ host: HOST, since, older: false, employer: "Itron", opened: [] }]);
  expect(JSON.stringify(db.prepare("select * from trace_events").all())).not.toContain("481920");
});

it("an older email's confirmation link once, then it's known as opened", async () => {
  const { call, asked } = await start();
  await call("POST", "/jobs/j1/account", { host: HOST });
  const since = new Date().toISOString();
  expect((await call("POST", "/jobs/j1/verification", { host: HOST, since, older: true })).data).toMatchObject({ link: `https://${HOST}/en-US/Careers/activate/old` });
  await call("POST", "/jobs/j1/verification", { host: HOST, since, older: true });
  expect((asked[1] as { opened: string[] }).opened).toEqual([linkMark(`https://${HOST}/en-US/Careers/activate/old`)]);
});

describe("attempts", () => {
  const save = (call: Awaited<ReturnType<typeof start>>["call"], runId: string, status: string, reason = "") =>
    call("POST", "/jobs/j1/attempt", { runId, status, reason }).then((r) => r.status);

  it("never lets a second run send what may have been sent", async () => {
    const { call } = await start();
    expect(await save(call, "r1", "sending")).toBe(200);
    expect(await save(call, "r2", "sending")).toBe(409);
    // The same run goes on: a code to enter, then Submit again, then the confirmation.
    expect(await save(call, "r1", "sending")).toBe(200);
    expect(await save(call, "r1", "unconfirmed")).toBe(200);
    expect(await save(call, "r2", "sending")).toBe(409);
    expect((await call("DELETE", "/jobs/j1/attempt")).status).toBe(404);
    expect(await save(call, "r1", "submitted")).toBe(200);
    expect(await save(call, "r1", "held")).toBe(409);
  });

  it("a held job can be tried again", async () => {
    const { call } = await start();
    expect(await save(call, "r1", "held", "a captcha")).toBe(200);
    expect((await call("GET", "/attempts")).data).toMatchObject([{ jobId: "j1", status: "held", reason: "a captcha" }]);
    expect(await save(call, "r2", "sending")).toBe(200);
  });
});
