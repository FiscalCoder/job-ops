import { createHash } from "node:crypto";
import { questionKey } from "../claude/questions.js";
import type { ClaudeAnswersRepo } from "../store/claude-answers-repo.js";
import { normChoiceText } from "../store/choice-picks-repo.js";
import type { FormSchema } from "./form-schema.js";
import type { PlanEntry } from "./planner.js";

/**
 * What a field showed in the end, when that wasn't what was planned: "Are you legally able to work
 * in India?" planned as "India", and Claude, on the page, set it to "Yes". Kept per job, so the next
 * visit (the server's, or the phone's; what you changed on the phone counts too) plans "Yes" and the plain filler sets it: no Claude. The
 * value is kept and not the clicks: those break when the page changes. Used only while the plan
 * itself still says what it said then, so an answer you correct comes first.
 */

type Value = string | readonly string[];
interface Settled {
  readonly planned: Value | null;
  readonly value: Value;
}
export interface SettledField {
  readonly ref: string;
  readonly label: string;
  readonly planned: Value | null;
  readonly value: Value;
}

const same = (a: Value | null, b: Value | null) => JSON.stringify(a) === JSON.stringify(b);
const keyOf = (jobId: string, ref: string, label: string) =>
  createHash("sha256").update(JSON.stringify(["settled", jobId, questionKey(ref, label)])).digest("hex");

type Field = FormSchema["fields"][number];
/** The form's own choices for a kept value; null when it doesn't offer them (any more). */
function choicesFor(value: Value, field: Field | undefined): Field["options"] | null {
  if (!field?.options.length) return [];
  const values = [value].flat();
  const listed = values.flatMap((v) => field.options.find((o) => normChoiceText(o.label) === normChoiceText(v)) ?? []);
  return listed.length === values.length ? listed : null;
}

export function createSettled(store: ClaudeAnswersRepo) {
  const get = (jobId: string, ref: string, label: string) => store.get(keyOf(jobId, ref, label)) as Settled | null;

  return {
    save(jobId: string, field: SettledField): void {
      const before = get(jobId, field.ref, field.label);
      // Planned from what was settled before, and it took something else this time.
      const planned = before && same(before.value, field.planned) ? before.planned : field.planned;
      store.save(keyOf(jobId, field.ref, field.label), { planned, value: field.value } satisfies Settled, "page");
    },

    /** A question with no answer in the plan that got one on the page: nothing to ask Claude. */
    has(jobId: string, field: Field): boolean {
      const was = get(jobId, field.ref, field.label);
      return was?.planned === null && choicesFor(was.value, field) !== null;
    },

    entry(jobId: string, entry: PlanEntry, field: Field | undefined): PlanEntry {
      const was = get(jobId, entry.ref, entry.label);
      if (!was || !same(was.planned, entry.value) || entry.type === "file") return entry;
      const listed = choicesFor(was.value, field);
      if (!listed) return entry;
      const words = listed.length ? listed.map((o) => o.label) : [was.value].flat();
      return {
        ...entry,
        status: "fill",
        value: entry.type === "multiselect" || words.length > 1 ? words : (words[0] ?? null),
        optionValues: listed.length ? listed.map((o) => o.value) : null,
        actionClass: entry.actionClass === "auto" ? "confirm" : entry.actionClass,
        reason: "What this field took the last time this form was opened",
        check: "Set on the page last time",
      };
    },
  };
}
