import type { ResumeFacts } from "../plan/resume-facts.js";
import type { KitGroup, KitItem } from "./kit.js";

/**
 * Checks the tailored resume PDF as an application system reads it: its text layer, not the
 * resume data it was built from (freehire's atscheck rule: a field the template never prints
 * counts for nothing). Plain code, no AI.
 */

export interface PdfText {
  readonly text: string;
  readonly pages: number;
}

/** The PDF's text layer and page count. */
export async function readPdf(bytes: Uint8Array): Promise<PdfText> {
  const { default: pdfParse } = await import("pdf-parse/lib/pdf-parse.js");
  const data = await pdfParse(Buffer.from(bytes));
  return { text: data.text ?? "", pages: data.numpages ?? 0 };
}

const HEADINGS = ["Experience", "Education", "Skills"] as const;
/** Less text than this is a scanned or image-only resume to a parser. */
const MIN_TEXT = 200;

const squash = (text: string) => text.toLowerCase().replace(/\s+/g, " ");
const digits = (text: string) => text.replace(/\D/g, "");

const check = (
  key: string,
  label: string,
  problem: string | null,
): KitItem => ({
  key: `check:${key}`,
  label,
  value: problem ?? "OK",
});

export function checkResume(
  pdf: PdfText,
  resume: ResumeFacts,
  firstName: string | null,
): KitGroup {
  const text = squash(pdf.text);
  const missing = (values: readonly (string | null | undefined)[]) =>
    values.filter(
      (value): value is string =>
        Boolean(value?.trim()) && !text.includes(squash(value as string)),
    );

  const phone = digits(resume.phone ?? "").slice(-10);
  const contact = [
    ...missing([firstName, resume.email]),
    ...(phone && !digits(pdf.text).includes(phone)
      ? [resume.phone as string]
      : []),
  ];
  const skills = missing(resume.skills.flatMap((s) => s.keywords));
  const headings = missing(HEADINGS);
  const readable = pdf.text.trim().length >= MIN_TEXT;

  return {
    name: "Resume check",
    items: [
      check(
        "text",
        "Readable text",
        readable
          ? null
          : "Almost no text: application systems will read an empty resume",
      ),
      {
        key: "check:pages",
        label: "Pages",
        value:
          pdf.pages > 2
            ? `${pdf.pages}: most recruiters expect 1–2`
            : String(pdf.pages),
      },
      check(
        "contact",
        "Name, email, phone",
        contact.length ? `Missing: ${contact.join(", ")}` : null,
      ),
      check(
        "headings",
        "Section headings",
        headings.length ? `Missing: ${headings.join(", ")}` : null,
      ),
      check(
        "skills",
        "Tailored skills printed",
        skills.length ? `Not in the PDF: ${skills.join(", ")}` : null,
      ),
    ],
  };
}
