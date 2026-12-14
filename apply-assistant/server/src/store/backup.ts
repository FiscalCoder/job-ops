import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

/** A copy of the database a day, the newest five kept, with the key its saved passwords need. */
const KEEP = 5;
const COPY = /^apply-\d{4}-\d{2}-\d{2}\.db$/;

/** Makes today's copy unless it's there; the new file's name, or null. */
export function backUpOnceADay(db: DatabaseSync, dataDir: string, now: Date = new Date()): string | null {
  const dir = path.join(dataDir, "backups");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `apply-${now.toISOString().slice(0, 10)}.db`;
  const file = path.join(dir, name);
  if (existsSync(file)) return null;
  // Half a copy never looks like a whole one.
  const partial = `${file}.partial`;
  rmSync(partial, { force: true });
  db.prepare("vacuum into ?").run(partial);
  renameSync(partial, file);
  const key = path.join(dataDir, ".account-key");
  if (existsSync(key)) copyFileSync(key, path.join(dir, ".account-key"));
  const old = readdirSync(dir).filter((f) => COPY.test(f)).sort().reverse().slice(KEEP);
  for (const each of old) rmSync(path.join(dir, each), { force: true });
  return name;
}
