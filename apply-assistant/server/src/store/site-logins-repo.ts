import type { DatabaseSync } from "node:sqlite";
import { currentUser } from "./owner.js";
import { open, seal } from "./site-accounts-repo.js";

/**
 * Sign-ins you shared from your own Chrome, one per application site ("Share this site's
 * sign-in"): the site's own cookies, sealed like the site passwords.
 */

export interface SiteLogin {
  readonly host: string;
  /** chrome.cookies.Cookie, as the extension read them. */
  readonly cookies: readonly unknown[];
  readonly savedAt: string;
}

export function createSiteLoginsRepo(db: DatabaseSync, key: Buffer) {
  const saveStmt = db.prepare(
    `insert into site_logins (user_id, host, sealed, until, saved_at) values (?, ?, ?, ?, ?)
     on conflict (user_id, host) do update set sealed = excluded.sealed, until = excluded.until, saved_at = excluded.saved_at`,
  );
  const listStmt = db.prepare(
    "select host, until, saved_at as savedAt from site_logins where user_id = ? order by host",
  );
  const allStmt = db.prepare("select host, sealed, saved_at as savedAt from site_logins where user_id = ?");
  const removeStmt = db.prepare("delete from site_logins where user_id = ? and host = ?");
  const context = (host: string) => `${currentUser()}|login|${host}`;
  return {
    save(host: string, cookies: readonly unknown[], until: string | null): void {
      saveStmt.run(currentUser(), host, seal(JSON.stringify(cookies), key, context(host)), until, new Date().toISOString());
    },
    /** Without cookies. */
    list(): unknown[] {
      return listStmt.all(currentUser());
    },
    withCookies(): SiteLogin[] {
      return (allStmt.all(currentUser()) as unknown as { host: string; sealed: string; savedAt: string }[]).map(
        ({ host, sealed, savedAt }) => ({ host, savedAt, cookies: JSON.parse(open(sealed, key, context(host))) as unknown[] }),
      );
    },
    remove(host: string): boolean {
      return Number(removeStmt.run(currentUser(), host).changes) > 0;
    },
  };
}

export type SiteLoginsRepo = ReturnType<typeof createSiteLoginsRepo>;
