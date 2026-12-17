import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getUserId } from "@infra/request-context";
import { getDataDir } from "@server/config/dataDir";

/**
 * Fork: your own work notes (the Intast interview context: projects, numbers, decisions), the
 * evidence per-job experience bullets are written from. They are personal, so they live only
 * in the server's data folder (never in the repo), and Job Ops is shared, so only their owner's
 * jobs ever see them.
 */
export interface WorkNote {
  readonly name: string;
  readonly text: string;
}

const notesDir = (): string =>
  process.env.WORK_NOTES_DIR?.trim() || join(getDataDir(), "work-notes");

/** Per-job experience bullets go into PDFs only while this is on. */
export const workNotesTailoringOn = (): boolean =>
  process.env.WORK_NOTES_TAILORING === "1";

/** The owner's notes, one per .md file; none for anyone else, or when there are none. */
export function loadWorkNotes(userId = getUserId()): WorkNote[] {
  const owner = (
    process.env.WORK_NOTES_USER_ID || process.env.INTAST_USER_ID
  )?.trim();
  if (!owner || userId !== owner) return [];
  let files: string[];
  try {
    files = readdirSync(notesDir())
      .filter((file) => file.endsWith(".md"))
      .sort();
  } catch {
    return [];
  }
  return files
    .map((file) => ({
      name: file.replace(/\.md$/, ""),
      text: readFileSync(join(notesDir(), file), "utf8").trim(),
    }))
    .filter((note) => note.text);
}
