import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { createApp } from "../src/http/app.js";
import type { JobOpsApi } from "../src/jobops/client.js";
import { openStore } from "../src/store/db.js";

let close: (() => void) | undefined;
afterEach(() => close?.());

it("keeps a shared sign-in sealed, per user, and only that site's own cookies", async () => {
  const jobOps = { me: async (t: string) => ({ id: t, username: t }) } as unknown as JobOpsApi;
  const db = openStore(":memory:");
  const server = createApp({ jobOps, db, authCacheSeconds: 60 }).listen(0);
  await new Promise((r) => server.once("listening", r));
  close = () => server.close();
  const call = async (method: string, url: string, body?: unknown, token = "u1") => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${url}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, data: ((await res.json()) as { data?: unknown }).data };
  };
  const host = "apply.careers.acme.com";
  const cookie = { name: "s", value: "secret-1", domain: host, path: "/", secure: true, httpOnly: true, hostOnly: true, sameSite: "lax" };
  const save = (h: string, domain: string) => call("POST", "/site-logins", { host: h, until: null, cookies: [{ ...cookie, domain }] });

  expect((await save(host, host)).status).toBe(200);
  expect((await save(host, `.${host}`)).status).toBe(200);
  expect((await save(host, ".acme.com")).status).toBe(400);
  expect((await save(host, `evil${host}`)).status).toBe(400);
  expect((await save("accounts.google.com", "accounts.google.com")).status).toBe(400);

  expect(JSON.stringify(db.prepare("select * from site_logins").all())).not.toContain("secret-1");
  expect(JSON.stringify((await call("GET", "/site-logins")).data)).not.toContain("secret-1");
  expect((await call("GET", "/site-logins/cookies")).data).toMatchObject([{ host, cookies: [{ value: "secret-1" }] }]);
  expect((await call("GET", "/site-logins/cookies", undefined, "u2")).data).toEqual([]);
  expect((await call("DELETE", `/site-logins/${host}`, undefined, "u2")).status).toBe(404);
  expect((await call("DELETE", `/site-logins/${host}`)).status).toBe(200);
  expect((await call("GET", "/site-logins")).data).toEqual([]);
});
