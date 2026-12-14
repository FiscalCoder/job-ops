import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { backUpOnceADay } from "../src/store/backup.js";

describe("the application server's own backups", () => {
  it("one a day, readable, the newest five kept, with the key", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "backup-"));
    const db = new DatabaseSync(path.join(dir, "apply.db"));
    db.exec("pragma journal_mode = wal; create table t (n integer); insert into t values (7)");
    writeFileSync(path.join(dir, ".account-key"), "key");
    const day = (n: number) => new Date(Date.UTC(2026, 11, n, 5));
    for (let n = 1; n <= 7; n++) expect(backUpOnceADay(db, dir, day(n))).toBe(`apply-2026-12-0${n}.db`);
    expect(backUpOnceADay(db, dir, day(7))).toBeNull();
    const kept = readdirSync(path.join(dir, "backups"));
    expect(kept.filter((f) => f.endsWith(".db")).sort()).toEqual([3, 4, 5, 6, 7].map((n) => `apply-2026-12-0${n}.db`));
    expect(existsSync(path.join(dir, "backups", ".account-key"))).toBe(true);
    const copy = new DatabaseSync(path.join(dir, "backups", "apply-2026-12-07.db"));
    expect(copy.prepare("select n from t").get()).toEqual({ n: 7 });
    copy.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
});
