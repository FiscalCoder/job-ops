import type { ApplyClient } from "../lib/api";

/**
 * A sign-in of yours, used by auto-apply: you sign in to an application site in your own Chrome
 * and share it; the server's browser loads it before it starts. Only that site's own cookies,
 * never your Google (or other) account's.
 */

const INSTALLED = "installedLogins";

/** The site of an address: its host without "www.". */
export function siteOf(url: string | undefined): string | null {
  try {
    const { protocol, hostname } = new URL(url ?? "");
    return protocol === "https:" ? hostname.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}

/** When the sign-in ends at the latest, by the site's own dates; null when it gives none. */
export function lastsUntil(cookies: readonly chrome.cookies.Cookie[]): string | null {
  // Sign-in cookies are hidden from the page's scripts; visitor counters, often set for years, aren't.
  const dates = cookies.flatMap((c) => (c.httpOnly && c.expirationDate ? [c.expirationDate] : []));
  return dates.length ? new Date(Math.max(...dates) * 1000).toISOString() : null;
}

/** Call from a click: Chrome asks you to allow the site the first time. */
export async function shareLogin(client: ApplyClient, host: string): Promise<void> {
  if (!(await chrome.permissions.request({ origins: [`https://*.${host}/*`] })))
    throw new Error(`Allow ${host} in Chrome's question to share its sign-in`);
  // shortcut: a sign-in kept on the parent domain (.acme.com for careers.acme.com) isn't read, since
  // that may open more than the careers site; add it per site if one needs it.
  const cookies = await chrome.cookies.getAll({ domain: host });
  if (!cookies.length) throw new Error(`${host} has no sign-in here. Sign in on that tab first`);
  await client.saveSiteLogin({ host, cookies, until: lastsUntil(cookies) });
}

/**
 * The server's browser, before a run. One shared since the last run replaces what's there; else
 * only missing cookies are put back, so one the site renewed in the meantime stays.
 */
export async function loadSharedLogins(client: ApplyClient): Promise<string[]> {
  const logins = await client.siteLoginCookies();
  const stored = (await chrome.storage.local.get(INSTALLED))[INSTALLED] as Record<string, string> | undefined;
  const loaded: string[] = [];
  for (const { host, cookies, savedAt } of logins) {
    const isNew = stored?.[host] !== savedAt;
    const have = new Set((await chrome.cookies.getAll({ domain: host })).map((c) => `${c.name}|${c.domain}|${c.path}`));
    let failed = 0;
    for (const c of cookies) {
      if (c.expirationDate && c.expirationDate * 1000 < Date.now()) continue;
      if (!isNew && have.has(`${c.name}|${c.domain}|${c.path}`)) continue;
      const set = await chrome.cookies
        .set({
          url: `https://${c.domain.replace(/^\./, "")}${c.path}`,
          name: c.name,
          value: c.value,
          path: c.path,
          secure: c.secure,
          httpOnly: c.httpOnly,
          sameSite: c.sameSite,
          ...(c.hostOnly ? {} : { domain: c.domain }),
          ...(c.expirationDate ? { expirationDate: c.expirationDate } : {}),
        })
        .catch(() => null);
      if (!set) failed++;
    }
    loaded.push(`${host}${failed ? ` (${failed} of ${cookies.length} cookies refused)` : ""}`);
  }
  await chrome.storage.local.set({ [INSTALLED]: Object.fromEntries(logins.map((l) => [l.host, l.savedAt])) });
  return loaded;
}
