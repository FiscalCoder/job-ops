import type { Step } from "../fill/supervisor";

/**
 * Unattended autopilot sends a page only when nothing on it would have needed you. Anything
 * else holds the application (nothing sent) with the reason.
 */

/** Answered from what you've saved, never estimated: work rights, pay, personal declarations, and promises that no AI was used. */
export const SENSITIVE =
  /visa|sponsor|work (permit|authori[sz]ation)|(authori[sz]ed|eligible|legal(ly)?|right) to work|citizen|nationality|immigration|salary|compensation|\bctc\b|\b(expected|current|base|desired) pay\b|remuneration|criminal|convict|felony|background check|non-?compete|sanction|export control|security clearance|disabilit|veteran|\bown words\b|plagiari|\b(not|without|no|never)\b.{0,60}\b(ai|artificial intelligence|chatgpt)\b/i;

/** The server's note on a low-confidence answer (planner.ts, unsure). */
const BEST_GUESS = /^Claude was unsure/;

/** Set without an answer planned from what you've saved. An unsure plan carries a `check`. */
const guessed = (step: Step): boolean =>
  step.entry.status === "needs-you" || step.entry.value === null;

/**
 * A list without your diploma was given the nearest degree above it ("Master of Science"): yours
 * to choose when you're there, never claimed for you when you aren't.
 */
export const overstatesDegree = (step: Step, shown: string): boolean =>
  /diploma/i.test([step.value ?? ""].flat().join(" ")) &&
  !/diploma/i.test(shown) &&
  /\bmaster|\bm\.?sc?\b/i.test(shown);

/** Why this page can't be sent without you, or null when it can. */
export function holdReason(
  steps: readonly Step[],
  problems: readonly string[],
): string | null {
  for (const step of steps) {
    const { label, required, check } = step.entry;
    if (step.state === "skipped" && required) return `No answer for "${label}"`;
    if (step.state !== "done") continue;
    if (SENSITIVE.test(label) && guessed(step))
      return `"${label}" has no saved answer of yours`;
    // A best estimate goes in when you're away (you asked for that); a claim nothing backs doesn't.
    if (check && (SENSITIVE.test(label) || !BEST_GUESS.test(check)))
      return `Unsure about "${label}": ${check}`;
  }
  return problems[0] ? `The page says: ${problems[0]}` : null;
}
