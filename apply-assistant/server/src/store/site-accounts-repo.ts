import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { currentUser } from "./owner.js";

/**
 * Accounts autopilot made on application sites that need one: your email and a password of its
 * own per site, sealed (AES-256-GCM) with a key kept outside the database.
 */

export interface SiteAccount {
  readonly host: string;
  readonly email: string;
  readonly password: string;
  /** False until the site accepted it: the next try signs up, not in. */
  readonly ready: boolean;
}

interface Row {
  host: string;
  email: string;
  sealed: string;
  ready: number;
}

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** The sealing key, made on first use (readable only by the server's own user). */
export function loadAccountKey(file: string): Buffer {
  try {
    writeFileSync(file, randomBytes(KEY_BYTES).toString("base64"), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const key = Buffer.from(readFileSync(file, "utf8").trim(), "base64");
  if (key.length !== KEY_BYTES) throw new Error(`${file} isn't a valid account key`);
  return key;
}

export function seal(text: string, key: Buffer, context: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(context));
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

export function open(sealed: string, key: Buffer, context: string): string {
  const raw = Buffer.from(sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, IV_BYTES))
    .setAAD(Buffer.from(context))
    .setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([
    decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]).toString("utf8");
}

/** What is kept of a confirmation link once opened (the same in Job Ops' verification-mail.ts). */
export const linkMark = (link: string): string => createHash("sha256").update(link).digest("hex").slice(0, 32);
const OPENED_KEPT = 50;

const KINDS = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnpqrstuvwxyz", "23456789", "!@#$%"];
const PASSWORD_LENGTH = 16;

/** 16 characters with one of every kind sites ask for, and no letter three times in a row. */
export function newPassword(): string {
  const pick = (from: string) => from[randomInt(from.length)] ?? "";
  for (;;) {
    const all = KINDS.join("");
    const chars = [...KINDS.map(pick), ...Array.from({ length: PASSWORD_LENGTH - KINDS.length }, () => pick(all))];
    for (let i = chars.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [chars[i], chars[j]] = [chars[j] ?? "", chars[i] ?? ""];
    }
    const password = chars.join("");
    if (!/(.)\1\1/.test(password)) return password;
  }
}

export function createSiteAccountsRepo(db: DatabaseSync, key: Buffer) {
  const getStmt = db.prepare("select * from site_accounts where user_id = ? and host = ?");
  const addStmt = db.prepare(
    "insert or ignore into site_accounts (user_id, host, email, sealed) values (?, ?, ?, ?)",
  );
  const readyStmt = db.prepare(
    "update site_accounts set ready = 1, updated_at = datetime('now') where user_id = ? and host = ?",
  );
  const renewStmt = db.prepare(
    "update site_accounts set sealed = ?, ready = 0, updated_at = datetime('now') where user_id = ? and host = ?",
  );
  const openedStmt = db.prepare("select opened_links from site_accounts where user_id = ? and host = ?");
  const openStmt = db.prepare("update site_accounts set opened_links = ? where user_id = ? and host = ?");
  const listStmt = db.prepare(
    "select host, email, ready, created_at as createdAt from site_accounts where user_id = ? order by host",
  );
  const context = (host: string) => `${currentUser()}|${host}`;
  const get = (host: string): SiteAccount | null => {
    const row = getStmt.get(currentUser(), host) as Row | undefined;
    return row
      ? {
          host,
          email: row.email,
          password: open(row.sealed, key, context(host)),
          ready: row.ready === 1,
        }
      : null;
  };
  return {
    get,
    /** This site's account; made (not yet used) the first time it's asked for. */
    forSite(host: string, email: string): SiteAccount {
      addStmt.run(currentUser(), host, email, seal(newPassword(), key, context(host)));
      const account = get(host);
      if (!account) throw new Error(`Couldn't save the account for ${host}`);
      return account;
    },
    /** A new password, set through the site's "Forgot your password?": the old one didn't work. */
    renew(host: string): SiteAccount | null {
      renewStmt.run(seal(newPassword(), key, context(host)), currentUser(), host);
      return get(host);
    },
    /** The confirmation links opened for this site, as marks. */
    openedLinks(host: string): string[] {
      const row = openedStmt.get(currentUser(), host) as { opened_links: string } | undefined;
      return row ? (JSON.parse(row.opened_links) as string[]) : [];
    },
    linkOpened(host: string, link: string): void {
      const marks = [...new Set([linkMark(link), ...this.openedLinks(host)])].slice(0, OPENED_KEPT);
      openStmt.run(JSON.stringify(marks), currentUser(), host);
    },
    markReady(host: string): boolean {
      return Number(readyStmt.run(currentUser(), host).changes) > 0;
    },
    /** Without passwords. */
    list(): unknown[] {
      return listStmt.all(currentUser());
    },
  };
}

export type SiteAccountsRepo = ReturnType<typeof createSiteAccountsRepo>;
