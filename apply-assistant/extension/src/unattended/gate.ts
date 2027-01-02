import type { Step } from "../fill/supervisor";

/**
 * Unattended autopilot sends a page only when nothing on it would have needed you. Anything
 * else holds the application (nothing sent) with the reason.
 */

/** Answered from what you've saved, never estimated: work rights, pay, personal declarations, and promises that no AI was used. */
export const SENSITIVE =
  /visa|sponsor|work (permit|authori[sz]ation)|(authori[sz]ed|eligible|legal(ly)?|right) to work|citizen|nationality|immigration|salary|compensation|\bctc\b|\b(expected|current|base|desired) pay\b|remuneration|criminal|convict|felony|background check|non-?compete|sanction|export control|security clearance|disabilit|veteran|asylum|refugee|\bown words\b|plagiari|\b(not|without|no|never)\b.{0,60}\b(ai|artificial intelligence|chatgpt)\b|\b(ai|artificial intelligence)\b.{0,30}\b(polic(y|ies)|guidelines?|disclosure|use in (this|the|your) application)\b|\b(polic(y|ies)|guidelines?|statement|promise|declaration)\b.{0,40}\b(ai|artificial intelligence)\b/i;

/** The server's note on a low-confidence answer (planner.ts, unsure). */
const BEST_GUESS = /^Claude was unsure/;

/** Set without an answer planned from what you've saved. An unsure plan carries a `check`. */
const guessed = (step: Step): boolean =>
  step.entry.status === "needs-you" || step.entry.value === null;

/**
 * A list without your diploma gets its closest choice, also a Master's (your call, 2026-12-14);
 * a doctorate is never close to one.
 */
export const overstatesDegree = (step: Step, shown: string): boolean =>
  /diploma/i.test([step.value ?? ""].flat().join(" ")) &&
  !/diploma/i.test(shown) &&
  /\bph\.? ?d|doctor/i.test(shown);

/** Why this page can't be sent without you, or null when it can. */
export function holdReason(
  steps: readonly Step[],
  problems: readonly string[],
): string | null {
  // Called optional, but an application without your resume isn't one to send: the site refused the
  // upload (Emerson, ORA_ATTACHMENT_LIMIT_EXCEEDED). A box that only reads it into the form is none.
  const resumes = steps.filter((s) => s.entry.source === "jobops:tailored-pdf" && !/\b(import|autofill|auto-fill|parse)\b/i.test(s.entry.label));
  if (resumes.some((s) => s.state === "skipped") && !resumes.some((s) => s.state === "done")) return "Your resume couldn't be attached";
  for (const step of steps) {
    const { label, required, check, status, reason } = step.entry;
    if (step.state === "skipped" && required) return `No answer for "${label}"`;
    // Optional, but worth an answer Claude couldn't get to (the server says so): not sent blank.
    if (step.state === "skipped" && status === "needs-you")
      return `"${label}" is still blank: ${reason ?? "no answer yet"}`;
    if (step.state !== "done") continue;
    // The choice counts too: "please confirm which applies" was answered "granted asylum".
    const about = `${label} ${[step.value ?? ""].flat().join(" ").slice(0, 200)}`;
    if (SENSITIVE.test(about) && guessed(step))
      return `"${label}" has no saved answer of yours`;
    // A best estimate goes in when you're away (you asked for that); a claim nothing backs doesn't.
    if (check && (SENSITIVE.test(about) || !BEST_GUESS.test(check)))
      return `Unsure about "${label}": ${check}`;
  }
  return problems[0] ? `The page says: ${problems[0]}` : null;
}
