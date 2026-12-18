/**
 * What a self-heal fix may change. Claude never sees or runs this; a fix that breaks one rule is
 * thrown away. The point is that a fix adds: what works today, its tests and the send rules stay.
 */

export interface FileChange {
  readonly path: string;
  readonly status: "added" | "changed" | "deleted";
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

const ALLOWED = /^apply-assistant\/((server\/(src|test)|extension\/(src|entrypoints|test|e2e))\/[\w./-]+|auto-apply\/[\w-]+)\.(ts|mjs)$/;
const TEST = /^apply-assistant\/(server\/test|extension\/(test|e2e))\//;
const UNIT_TEST = /^apply-assistant\/(server|extension)\/test\/.+\.test\.ts$/;
/** Sending, sign-ins, passwords, who may see what, spending, the database, and self-heal itself. */
const PROTECTED = [
  "server/src/(index|config)\\.ts",
  "server/src/http/(auth|security|ownership|unattended-routes|settings-routes)\\.ts",
  "server/src/store/(db|owner|attempts-repo|site-accounts-repo|trace-store|applied-cleanup)\\.ts",
  "server/src/claude/(access|daily-cap|subscription|off|fact-guard|pricing)\\.ts",
  "server/src/tools/",
  "server/test/(kept-fixes|self-heal)",
  "extension/src/unattended/(gate|wall|helper|keep-alive)\\.ts",
  "extension/src/lib/settings\\.ts",
  // Which job, how many a day, and the round's login; what it does after an application isn't.
  "auto-apply/(pick|token|practice)\\.",
];
const NEVER = new RegExp(`^apply-assistant/(${PROTECTED.join("|")})`);
/** The same, for Claude to read before it starts. */
export const PROTECTED_FILES: string = PROTECTED.map((p) => p.replaceAll("\\", "")).join(", ");
/** Lines that decide whether something is sent, or keep a limit: never taken out. */
const KEEP_LINES =
  /\bhold\(|holdReason|overstatesDegree|SENSITIVE|NOT_OURS|NOT_CODE|captcha|"sending"|\.sent\b|\bMAX_\w+|_LIMIT|claudeSpent|takeoverSkipped|linkedin|naukri|indeed|AbortSignal/i;
/** A form filler needs none of these; a page that talked Claude into something might. */
const NO_NEW =
  /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket|\beval\(|new Function|child_process|node:(fs|net|http|https|os)\b|\bprocess\.|chrome\.(cookies|downloads|management)|https?:\/\/(?!([\w-]+\.)*example\b)/;

export const LIMITS = { sourceFiles: 6, added: 250, removed: 40 } as const;

const SECRET = /sk-ant-|ghp_|github_pat_|-----BEGIN|eyJ[\w-]{20,}\.|[\w.+-]+@(?!example\.|[\w.-]*\.example\b)[\w-]+\.[a-z]{2,}/i;

/** Reads `git diff --unified=0 --no-renames` text. */
export function parseDiff(diff: string): FileChange[] {
  return diff
    .split(/^diff --git /m)
    .slice(1)
    .map((part) => {
      const lines = part.split("\n");
      const path = /^a\/(.+) b\/\1$/.exec(lines[0] ?? "")?.[1] ?? `unreadable: ${lines[0]}`;
      const body = lines.slice(Math.max(1, lines.findIndex((l) => l.startsWith("@@"))));
      const status = /^new file mode/m.test(part) ? "added" : /^deleted file mode/m.test(part) ? "deleted" : "changed";
      return {
        path,
        status,
        added: body.filter((l) => l.startsWith("+")).map((l) => l.slice(1)),
        removed: body.filter((l) => l.startsWith("-")).map((l) => l.slice(1)),
      };
    });
}

/** The line with every private text in it hidden, the longest first so none is left in part. */
const hide = (line: string, secrets: readonly string[]): string =>
  [...secrets]
    .sort((x, y) => y.length - x.length)
    .reduce((text, s) => text.replace(new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "⟪private⟫"), line);

/** Why this fix is refused; empty when it may go on to the tests. */
export function refusals(changes: readonly FileChange[], secrets: readonly string[]): string[] {
  const out: string[] = [];
  if (!changes.length) return ["Nothing was changed"];
  const source = changes.filter((c) => !TEST.test(c.path));
  for (const { path, status, added, removed } of changes) {
    if (!ALLOWED.test(path) || NEVER.test(path)) out.push(`${path}: self-heal may not change this file`);
    if (status === "deleted") out.push(`${path}: files are never deleted`);
    if (TEST.test(path) && removed.some((l) => l.trim()))
      out.push(`${path}: an existing test was changed; tests are only added to`);
    if (TEST.test(path) && added.some((l) => /\.(only|skip|todo|fails)\b/.test(l)))
      out.push(`${path}: a test is skipped or singled out`);
    const gone = removed.filter((l) => KEEP_LINES.test(l) && !added.some((a) => a.trim() === l.trim()));
    if (!TEST.test(path) && gone.length)
      out.push(`${path}: a line that guards sending or a limit was taken out: ${gone[0]?.trim().slice(0, 120)}`);
    const risky = added.find((l) => NO_NEW.test(l));
    if (risky) out.push(`${path}: not allowed in a fix: ${risky.trim().slice(0, 120)}`);
    if (added.some((l) => SECRET.test(l))) out.push(`${path}: looks like it holds a key or an email address`);
    // The private text itself isn't repeated: this reason goes back to Claude. Its line is, with
    // the text hidden, so the second try knows what to replace.
    const leaky = added.filter((l) => hide(l, secrets) !== l).slice(0, 3);
    if (leaky.length)
      out.push(
        `${path}: holds a company's name or one of the candidate's own answers (hidden as ⟪private⟫ below); use made-up ones:\n${leaky.map((l) => `    ${hide(l.trim(), secrets).slice(0, 160)}`).join("\n")}`,
      );
  }
  if (!source.length) out.push("Only tests were changed");
  if (source.length > LIMITS.sourceFiles) out.push(`${source.length} source files changed (at most ${LIMITS.sourceFiles})`);
  const sum = (pick: (c: FileChange) => readonly string[]) => source.reduce((n, c) => n + pick(c).filter((l) => l.trim()).length, 0);
  if (sum((c) => c.added) > LIMITS.added) out.push(`Too large a change: ${sum((c) => c.added)} new lines (at most ${LIMITS.added})`);
  if (sum((c) => c.removed) > LIMITS.removed)
    out.push(`Takes out ${sum((c) => c.removed)} lines of working code (at most ${LIMITS.removed}): add a fallback instead`);
  if (!changes.some((c) => UNIT_TEST.test(c.path) && c.added.some((l) => /\b(it|test)(\.each)?\(/.test(l))))
    out.push("No new unit test shows the problem (server/test or extension/test)");
  return [...new Set(out)];
}
