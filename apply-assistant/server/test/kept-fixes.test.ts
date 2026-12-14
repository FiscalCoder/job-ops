import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

/** KEPT_FIXES.md: each fix made after a real failure still has the test that keeps it working. */

const root = new URL("../../", import.meta.url);
const kept = readFileSync(new URL("KEPT_FIXES.md", root), "utf8")
  .split(/\r?\n/)
  .filter((line) => line.startsWith("- "))
  .map((line) => line.slice(2).split(" | ").map((part) => part.trim()));

it.each(kept)("still kept: %s", (_what, file = "", title = "") => {
  expect(title).not.toBe("");
  const test = new URL(file, root);
  expect(existsSync(test), `${file} is gone`).toBe(true);
  expect(readFileSync(test, "utf8").replaceAll('\\"', '"')).toContain(title);
});
