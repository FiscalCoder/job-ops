import { sameName } from "./history-blocks.js";
import type { ResumeFacts, YearMonth } from "./resume-facts.js";

/**
 * When you studied where, kept in the answer bank as one line per school:
 * "School | 2017-04-01 | 2020-04-01". A resume often has only the year a degree ended, while
 * forms ask for the start too.
 */

export const EDUCATION_DATES_KEY = "education.dates";

const DATE = /^(\d{4})(?:-(\d{1,2}))?(?:-\d{1,2})?$/;

function point(text: string | undefined): YearMonth | null {
  const match = DATE.exec(text?.trim() ?? "");
  if (!match) return null;
  const month = Number(match[2]);
  return { year: Number(match[1]), month: month >= 1 && month <= 12 ? month : null };
}

/** The resume with your saved dates on the schools they're for; the rest as they were. */
export function withEducationDates(
  resume: ResumeFacts,
  saved: string | undefined,
): ResumeFacts {
  const lines = (saved ?? "")
    .split(/\r?\n/)
    .map((line) => line.split("|").map((part) => part.trim()))
    .filter(([school]) => school);
  if (!lines.length) return resume;
  return {
    ...resume,
    education: resume.education.map((degree) => {
      const [, from, to] = lines.find(([school = ""]) => sameName(school, degree.school)) ?? [];
      const start = point(from);
      const end = point(to);
      return {
        ...degree,
        ...(start ? { start, startYear: start.year } : {}),
        ...(end ? { end, endYear: end.year } : {}),
      };
    }),
  };
}
