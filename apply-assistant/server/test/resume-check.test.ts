import { describe, expect, it } from "vitest";
import { checkResume, readPdf, summaryFlags } from "../src/kit/resume-check.js";
import { type ResumeFacts, resumeFacts } from "../src/plan/resume-facts.js";
import { fakeDesignResume } from "./fixtures/fake-resume.js";

/** A one-page PDF whose text layer holds `lines` (enough of the format for a parser). */
function pdfWith(lines: readonly string[]): Uint8Array {
  const escapePdf = (s: string) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const stream = `BT /F1 10 Tf 50 780 Td 12 TL ${lines
    .map((line) => `(${escapePdf(line)}) Tj T*`)
    .join(" ")} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  // Padded to a real file's size: this parser misreads PDFs of about 1 KB ("bad XRef entry").
  let body = `%PDF-1.4\n%${"x".repeat(16_000)}\n`;
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets
    .map((o) => `${String(o).padStart(10, "0")} 00000 n \n`)
    .join(
      "",
    )}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(body);
}

const resume = {
  email: "dev@example.com",
  phone: "+91 98765 43210",
  skills: [
    { name: "Frontend", keywords: ["React", "TypeScript"] },
    { name: "Backend", keywords: ["Node.js", "Kafka"] },
  ],
} as unknown as ResumeFacts;

const FULL = [
  "Bharat D",
  "dev@example.com | 98765-43210",
  "Experience",
  "Senior Engineer at Globex building React and Node.js services in TypeScript.",
  "Education",
  "B.Tech Computer Science",
  "Skills",
  "React, TypeScript, Node.js, PostgreSQL",
  "Shipped payments, onboarding and search features used by millions of people.",
];

const values = (group: ReturnType<typeof checkResume>) =>
  Object.fromEntries(group.items.map((item) => [item.label, item.value]));

describe("resume check", () => {
  it("reads the text layer and page count of a PDF", async () => {
    const pdf = await readPdf(pdfWith(FULL));
    expect(pdf.pages).toBe(1);
    expect(pdf.text).toContain("dev@example.com");
  });

  it("reports what the rendered PDF is missing", async () => {
    const group = checkResume(await readPdf(pdfWith(FULL)), resume, "Bharat");
    expect(group.name).toBe("Resume check");
    expect(values(group)).toEqual({
      "Readable text": "OK",
      Pages: "1",
      "Name, email, phone": "OK",
      "Section headings": "OK",
      "Tailored skills printed": "Not in the PDF: Kafka",
    });
  });

  it("flags an empty text layer, missing contacts and headings", () => {
    const group = checkResume({ text: "Skills", pages: 3 }, resume, "Bharat");
    expect(values(group)).toMatchObject({
      "Readable text":
        "Almost no text: application systems will read an empty resume",
      Pages: "3: most recruiters expect 1–2",
      "Name, email, phone": "Missing: Bharat, dev@example.com, +91 98765 43210",
      "Section headings": "Missing: Experience, Education",
    });
  });
});

describe("summary flags", () => {
  const base = resumeFacts(fakeDesignResume);
  const job = { title: "Engineer", employer: "Acme" };

  it("lists claims the base resume doesn't back, accepting the employer's name", () => {
    expect(
      summaryFlags(
        "Excited to join Acme after running Zephyrdb at scale.",
        base,
        job,
      ),
    ).toEqual(["Zephyrdb"]);
    expect(
      summaryFlags("Now building Zephyrdb-based tools.", base, job),
    ).toEqual(["Zephyrdb-based"]);
    expect(summaryFlags("Now building Acme-based tools.", base, job)).toEqual(
      [],
    );
    expect(summaryFlags(null, base, job)).toEqual([]);
  });
});
