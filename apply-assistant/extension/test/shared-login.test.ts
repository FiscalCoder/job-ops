import { afterEach, expect, it, vi } from "vitest";
import type { ApplyClient } from "../src/lib/api";
import { lastsUntil, loadSharedLogins, siteOf } from "../src/unattended/shared-login";

afterEach(() => vi.unstubAllGlobals());

const host = "apply.careers.acme.com";
const cookie = (name: string, value: string, more = {}) =>
  ({ name, value, domain: host, path: "/", secure: true, httpOnly: true, hostOnly: true, sameSite: "lax", session: true, storeId: "0", ...more }) as chrome.cookies.Cookie;

it("a newly shared sign-in replaces; after that only missing cookies are put back", async () => {
  const jar = new Map<string, chrome.cookies.Cookie>([["a", cookie("a", "old")]]);
  const kept: Record<string, unknown> = {};
  vi.stubGlobal("chrome", {
    cookies: {
      getAll: async () => [...jar.values()],
      set: async (c: chrome.cookies.SetDetails) => jar.set(c.name ?? "", cookie(c.name ?? "", c.value ?? "")),
    },
    storage: { local: { get: async () => ({ ...kept }), set: async (v: object) => void Object.assign(kept, v) } },
  });
  const shared = [cookie("a", "shared"), cookie("b", "shared"), cookie("gone", "x", { expirationDate: 1 })];
  const client = { siteLoginCookies: async () => [{ host, savedAt: "t1", cookies: shared }] } as unknown as ApplyClient;
  const values = () => Object.fromEntries([...jar].map(([k, c]) => [k, c.value]));

  expect(await loadSharedLogins(client)).toEqual([host]);
  expect(values()).toEqual({ a: "shared", b: "shared" });
  // The site renewed one, and Chrome dropped the other when it closed.
  jar.set("a", cookie("a", "renewed"));
  jar.delete("b");
  await loadSharedLogins(client);
  expect(values()).toEqual({ a: "renewed", b: "shared" });
});

it("reads the site and the sign-in's own end date", () => {
  expect(siteOf("https://www.acme.com/jobs")).toBe("acme.com");
  expect(siteOf("chrome://extensions")).toBeNull();
  expect(lastsUntil([cookie("a", "1", { expirationDate: 1_800_000_000 }), cookie("seen", "1", { httpOnly: false, expirationDate: 1_900_000_000 })])).toBe(new Date(1_800_000_000_000).toISOString());
  expect(lastsUntil([cookie("a", "1")])).toBeNull();
});
