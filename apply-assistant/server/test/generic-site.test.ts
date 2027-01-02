import type { AddressInfo } from "node:net";
import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MessagesApi } from "../src/claude/answerer.js";
import { createApp } from "../src/http/app.js";
import {
  type JobOpsApi,
  JobOpsError,
  type JobOpsJob,
} from "../src/jobops/client.js";
import { withEducationDates } from "../src/plan/education-dates.js";
import { parseGenericPage } from "../src/plan/generic-schema.js";
import { buildPlan } from "../src/plan/planner.js";
import { resumeFacts } from "../src/plan/resume-facts.js";
import type { WorkdayPage } from "../src/plan/workday-schema.js";
import { openStore } from "../src/store/db.js";
import { fakeDesignResume } from "./fixtures/fake-resume.js";

/**
 * Any company's own application page, read generically by the extension: planned from labels,
 * with Claude's steps for fields the extension can't fill by itself, kept as per-site recipes.
 */

type Field = WorkdayPage["fields"][number];
const field = (
  ref: string,
  label: string,
  kind: Field["kind"],
  more: Partial<Field> = {},
): Field => ({
  ref,
  key: ref,
  label,
  kind,
  required: false,
  options: [],
  ...more,
});

const careersPage: WorkdayPage = {
  system: "generic",
  step: "/careers/apply/123 · Apply for Senior Engineer",
  fields: [
    field("#first", "First Name *", "text", { required: true }),
    field("#last", "Last name", "text", { required: true }),
    field("#mail", "Email address", "text", { required: true }),
    field("#tel", "Mobile number", "text"),
    field("#cv", "Upload your CV", "file", { required: true }),
    field("#gender", "Gender", "dropdown", {
      options: ["Male", "Female", "Prefer not to say"],
    }),
    field("#city", "Which city do you live in?", "text", { required: true }),
    field("#privacy", "I agree to the privacy notice", "checkbox", {
      required: true,
    }),
  ],
};

const bank = new Map([
  ["identity.first_name", "Sam"],
  ["identity.last_name", "T"],
  ["location.current_city", "Bengaluru"],
]);

describe("a company's own page, planned from its labels", () => {
  it("names, email, phone, resume, city and consent from what you've saved; gender declines", () => {
    const plan = buildPlan({
      schema: parseGenericPage(careersPage, "Senior Engineer", resumeFacts(fakeDesignResume)),
      resume: resumeFacts(fakeDesignResume),
      bank,
    });
    const of = (ref: string) => plan.entries.find((e) => e.ref === ref);
    expect(of("#first")).toMatchObject({ status: "fill", value: "Sam" });
    expect(of("#last")).toMatchObject({ status: "fill", value: "T" });
    expect(of("#mail")?.source).toBe("resume:email");
    expect(of("#tel")?.source).toBe("resume:phone");
    expect(of("#cv")).toMatchObject({
      status: "fill",
      source: "jobops:tailored-pdf",
    });
    expect(of("#gender")).toMatchObject({
      status: "fill",
      value: "Prefer not to say",
      section: "demographic",
    });
    expect(of("#city")).toMatchObject({ status: "fill", value: "Bengaluru" });
    expect(of("#privacy")).toMatchObject({
      status: "fill",
      value: "I agree to the privacy notice",
      actionClass: "confirm",
    });
  });

  it("the resume goes only where a resume is asked for, not into Oracle's other attachments", () => {
    const oracle: WorkdayPage = {
      system: "generic",
      step: "/apply/section/1 · step 1 of 3",
      fields: [
        field("#import", "Import your profile from resume", "file"),
        field("#resume", "Upload Resume", "file"),
        field("#attachment", "Upload Attachment", "file"),
        field("#letter", "Cover Letter", "file"),
      ],
    };
    const plan = buildPlan({
      schema: parseGenericPage(oracle, "Senior Engineer", resumeFacts(fakeDesignResume)),
      resume: resumeFacts(fakeDesignResume),
      bank,
    });
    const of = (ref: string) => plan.entries.find((e) => e.ref === ref);
    expect(of("#import")?.source).toBe("jobops:tailored-pdf");
    expect(of("#resume")?.source).toBe("jobops:tailored-pdf");
    expect(of("#attachment")?.status).toBe("skip");
    expect(of("#letter")?.status).toBe("skip");

    // No upload names the resume: the first unnamed one is it, a second isn't.
    const unnamed = buildPlan({
      schema: parseGenericPage(
        {
          ...oracle,
          fields: [
            field("#a", "Drop or select", "file"),
            field("#b", "Upload", "file"),
            field("#c", "Supporting documents", "file", { required: true }),
          ],
        },
        "Senior Engineer",
        resumeFacts(fakeDesignResume),
      ),
      resume: resumeFacts(fakeDesignResume),
      bank,
    });
    const in2 = (ref: string) => unnamed.entries.find((e) => e.ref === ref);
    expect(in2("#a")?.source).toBe("jobops:tailored-pdf");
    expect(in2("#b")?.status).toBe("skip");
    expect(in2("#c")?.status).toBe("needs-you");

    // SmartRecruiters: a profile photo upload first, the resume's own dropzone unlabelled after
    // it. The photo never gets the resume; the dropzone does.
    const photo = buildPlan({
      schema: parseGenericPage(
        {
          ...oracle,
          fields: [
            field("#avatar", "Upload profile image", "file"),
            field("#drop", "Choose a file", "file", { required: true }),
          ],
        },
        "Senior Engineer",
        resumeFacts(fakeDesignResume),
      ),
      resume: resumeFacts(fakeDesignResume),
      bank,
    });
    const in3 = (ref: string) => photo.entries.find((e) => e.ref === ref);
    expect(in3("#avatar")?.status).toBe("skip");
    expect(in3("#drop")?.source).toBe("jobops:tailored-pdf");
  });
});

/** iCIMS: one fieldset per job, often already filled from the resume you uploaded. */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = Array.from({ length: 31 }, (_, i) => String(i + 1));

function jobBlock(id: string, n: number, shown: Partial<Record<string, string>> = {}): Field[] {
  const block = { id, heading: `Professional Experience (${n})` };
  const at = (suffix: string, label: string, kind: Field["kind"], options: string[] = []) =>
    field(`#${id}_${suffix}`, label, kind, {
      block,
      options,
      ...(shown[suffix] ? { value: shown[suffix] } : {}),
    });
  return [
    at("employer", "Employer", "text"),
    at("address", "Address", "text"),
    at("city", "City", "text"),
    at("zip", "Zip", "text"),
    at("country", "Country", "dropdown"),
    at("state", "State", "dropdown"),
    at("title", "Title", "text"),
    at("startMonth", "Start Date Month", "dropdown", MONTHS),
    at("startDay", "Start Date Day", "dropdown", DAYS),
    at("startYear", "Start Date Year", "text"),
    at("endMonth", "End Date Month", "dropdown", MONTHS),
    at("endDay", "End Date Day", "dropdown", DAYS),
    at("endYear", "End Date Year", "text"),
    at("description", "Description", "textarea"),
  ];
}

describe("education blocks with dates (Greenhouse)", () => {
  const page: WorkdayPage = {
    system: "generic",
    step: "/jobs/1 · Engineer",
    fields: [0, 1].flatMap((n) => {
      const block = { id: `Education-${n}`, heading: "Education" };
      return [
        field(`#school--${n}`, "School", "text", { block }),
        field(`#start-year--${n}`, "Start date year*", "text", { block, required: true }),
        field(`#end-year--${n}`, "End date year*", "text", { block, required: true }),
        field(`#start-month--${n}`, "Start date month", "text", { block }),
        field(`#grad--${n}`, "Graduation date", "text", { block }),
      ];
    }),
  };
  const planWith = (saved?: string) => {
    const resume = withEducationDates(resumeFacts(fakeDesignResume), saved);
    const plan = buildPlan({ schema: parseGenericPage(page, "Engineer", resume), resume, bank });
    return (ref: string) => plan.entries.find((e) => e.ref === ref);
  };

  it("fills the years from your saved dates, else from what the resume has", () => {
    const of = planWith("Some Institute of Technology | 2015-04-01 | 2019-04-01");
    expect(of("#start-year--0")).toMatchObject({ status: "fill", value: "2015" });
    expect(of("#end-year--0")).toMatchObject({ status: "fill", value: "2019" });
    expect(of("#start-month--0")?.value).toBe("April");
    expect(of("#grad--0")?.value).toBe("04/2019");
    // The other school has no saved line: its end year is on the resume, its start isn't.
    expect(of("#end-year--1")?.value).toBe("2015");
    expect(of("#start-year--1")?.status).toBe("needs-you");
  });

  it("without saved dates, a required start year is asked for, never silently left empty", () => {
    const of = planWith();
    expect(of("#end-year--0")?.value).toBe("2019");
    expect(of("#start-year--0")?.status).toBe("needs-you");
  });

  it("the same boxes outside a block (Greenhouse's own filler did the school)", () => {
    const resume = withEducationDates(
      resumeFacts(fakeDesignResume),
      "Some Institute of Technology | 2015 | 2019",
    );
    const alone = { ...page, fields: [field("#start-year--0", "Start date year*", "text")] };
    const plan = buildPlan({ schema: parseGenericPage(alone, "Engineer", resume), resume, bank });
    expect(plan.entries[0]).toMatchObject({ status: "fill", value: "2015" });
  });

  it("a school box that's really a search list gets \"Other\" to try, without Claude", () => {
    expect(planWith()("#school--0")).toMatchObject({
      value: "Some Institute of Technology",
      alternatives: ["Other", "Others"],
    });
  });
});

describe("work history blocks on a company's page (iCIMS)", () => {
  const icims: WorkdayPage = {
    system: "generic",
    step: "/jobs/1/candidate · Engineer",
    fields: [
      field("#home-address", "Address", "text"),
      // The site parsed your resume: the older job is in the first block.
      ...jobBlock("b1", 1, { employer: "Beta Pvt Ltd", title: "Engineer" }),
      ...jobBlock("b2", 2, { title: "Senior Engineer", startYear: "2023" }),
      ...jobBlock("b3", 3),
    ],
  };
  const withAddresses = new Map([
    ...bank,
    ["location.address_line1", "12 Home Street"],
    [
      "history.employer_addresses",
      "Beta | 5 Office Park, Baner | Pune | Maharashtra | 411045 | India\nAcme | | Remote | | | ",
    ],
  ]);
  const plan = buildPlan({
    schema: parseGenericPage(icims, "Engineer", resumeFacts(fakeDesignResume)),
    resume: resumeFacts(fakeDesignResume),
    bank: withAddresses,
  });
  const of = (ref: string) => plan.entries.find((e) => e.ref === ref);

  it("each block is the job it already shows, filled from that job", () => {
    expect(of("#b1_employer")).toMatchObject({ status: "fill", value: "Beta" });
    expect(of("#b1_title")?.value).toBe("Engineer");
    expect(of("#b1_startMonth")).toMatchObject({ value: "Jan", optionValues: ["Jan"] });
    expect(of("#b1_startDay")?.value).toBe("1");
    expect(of("#b1_startYear")?.value).toBe("2020");
    expect(of("#b1_endMonth")?.value).toBe("Aug");
    expect(of("#b1_endYear")?.value).toBe("2023");
    expect(of("#b1_description")?.value).toBe("Shipped things");
    // Matched by title and start year: Acme, still there, so no end date.
    expect(of("#b2_employer")?.value).toBe("Acme");
    expect(of("#b2_endMonth")?.status).toBe("skip");
    expect(of("#b2_endYear")?.status).toBe("skip");
  });

  it("the employer's saved address, never yours; nothing saved leaves it empty", () => {
    expect(of("#b1_address")?.value).toBe("5 Office Park, Baner");
    expect(of("#b1_city")?.value).toBe("Pune");
    expect(of("#b1_zip")?.value).toBe("411045");
    expect(of("#b1_state")?.value).toBe("Maharashtra");
    expect(of("#b1_country")?.value).toBe("India");
    expect(of("#b2_address")?.status).toBe("skip");
    expect(of("#b2_zip")?.status).toBe("skip");
    // Your own address still goes where the page asks for yours.
    expect(of("#home-address")?.value).not.toBe("5 Office Park, Baner");
  });

  it("a block with no job left is left alone", () => {
    for (const entry of plan.entries.filter((e) => e.ref.startsWith("#b3_")))
      expect(entry.status, entry.label).toBe("skip");
  });

  it("a block showing the wrong employer is still the job its title and dates show", () => {
    // An earlier fill put Acme in both blocks; the second's title and start year are Beta's.
    const damaged = buildPlan({
      schema: parseGenericPage(
        {
          ...icims,
          fields: [
            ...jobBlock("x1", 1, { employer: "Acme", title: "Mr.", startYear: "2026" }),
            ...jobBlock("x2", 2, { employer: "Acme", title: "Engineer", startYear: "2020" }),
          ],
        },
        "Engineer",
        resumeFacts(fakeDesignResume),
      ),
      resume: resumeFacts(fakeDesignResume),
      bank,
    });
    const at = (ref: string) => damaged.entries.find((e) => e.ref === ref);
    expect(at("#x1_employer")?.value).toBe("Acme");
    expect(at("#x1_title")?.value).toBe("Senior Engineer");
    expect(at("#x1_startYear")?.value).toBe("2023");
    expect(at("#x2_employer")?.value).toBe("Beta");
  });

  it("a pick the site made from its searched list is kept; an empty one is filled", () => {
    const parsed = buildPlan({
      schema: parseGenericPage(
        {
          ...icims,
          fields: jobBlock("k1", 1, { employer: "Beta", country: "India" }),
        },
        "Engineer",
        resumeFacts(fakeDesignResume),
      ),
      resume: resumeFacts(fakeDesignResume),
      bank: withAddresses,
    });
    const at = (ref: string) => parsed.entries.find((e) => e.ref === ref);
    expect(at("#k1_country")).toMatchObject({
      status: "skip",
      reason: "Filled by the page",
    });
    expect(at("#k1_state")?.value).toBe("Maharashtra");
  });

  it("a school or company the site misread is replaced with yours", async () => {
    const { historyCanonicals } = await import("../src/plan/history-blocks.js");
    const asSearch = (employer: string) => jobBlock("m1", 1, { employer, title: "Engineer", startYear: "2020" }).map((f) => (f.ref === "#m1_employer" ? { ...f, kind: "search" as const, options: [] } : f));
    const part = (employer: string) => historyCanonicals(asSearch(employer), resumeFacts(fakeDesignResume)).get("#m1_employer");
    expect(part("Pune Warehouse")).toMatch(/companyName$/);
    expect(part("Beta Pvt Ltd")).toMatch(/kept$/);
  });

  it("fewer blocks than jobs on your resume: one more is added with the site's Add More", async () => {
    const { blocksToAdd } = await import("../src/plan/history-blocks.js");
    const resume = resumeFacts(fakeDesignResume);
    // The site's saved profile had the older job only: your current one (Acme) has no block.
    expect(
      blocksToAdd(jobBlock("o1", 1, { employer: "Beta Pvt Ltd" }), resume),
    ).toEqual([{ section: "Professional Experience", count: 1 }]);
    expect(blocksToAdd(icims.fields, resume)).toEqual([]);
    // A page without work history blocks gets none.
    expect(blocksToAdd(careersPage.fields, resume)).toEqual([]);
  });
});

describe("Greenhouse's numbered employment entries", () => {
  const block = { id: "Employment-0", heading: "Employment" };
  const entry = (ref: string, label: string, kind: Field["kind"]) =>
    field(ref, label, kind, { block, required: kind !== "checkbox" });
  const page: WorkdayPage = {
    system: "generic",
    step: "/gomotive/jobs/1 · Backend Engineer",
    fields: [
      entry("#company-name-0", "Company name", "text"),
      entry("#title-0", "Title", "text"),
      entry("#start-date-month-0", "Start date month", "search"),
      entry("#start-date-year-0", "Start date year", "text"),
      entry("#end-date-month-0", "End date month", "search"),
      entry("#end-date-year-0", "End date year", "text"),
      entry('input[name="current-role-0"]', "Current role", "checkbox"),
    ],
  };
  const resume = resumeFacts(fakeDesignResume);
  const plan = buildPlan({
    schema: parseGenericPage(page, "Engineer", resume),
    resume,
    bank: new Map([...bank, ["work.earliest_start_date", "2026-11-20"]]),
  });
  const of = (ref: string) => plan.entries.find((e) => e.ref === ref);

  it("the first entry is your current job: its title and start, Current role ticked, no end", () => {
    expect(of("#company-name-0")?.value).toBe("Acme");
    // Never a saved salutation ("Mr.") or your earliest start date.
    expect(of("#title-0")?.value).toBe("Senior Engineer");
    expect(of("#start-date-month-0")?.value).toBe("September");
    expect(of("#start-date-year-0")?.value).toBe("2023");
    expect(of('input[name="current-role-0"]')?.status).toBe("fill");
    expect(of("#end-date-month-0")?.status).toBe("skip");
    expect(of("#end-date-year-0")?.status).toBe("skip");
  });

  it("one entry for two jobs: one more is added", async () => {
    const { blocksToAdd } = await import("../src/plan/history-blocks.js");
    expect(blocksToAdd(page.fields, resume)).toEqual([{ section: "Employment", count: 1 }]);
  });
});

describe("searched lists without your answer", () => {
  it("try a discipline's shorter wording, then Other; a school, Other or Others", async () => {
    const { educationFallbacks } = await import("../src/plan/planner.js");
    expect(educationFallbacks("discipline", "Information System Management")).toEqual([
      "Information System",
      "Other",
    ]);
    expect(educationFallbacks("school", "Ramakrishna Mission Vivekananda College")).toEqual([
      "Other",
      "Others",
    ]);
    expect(educationFallbacks("degree", "B.Com")).toEqual([]);
  });
});

const job: JobOpsJob = {
  id: "job-1",
  title: "Senior Engineer",
  employer: "Acme",
  status: "ready",
  jobUrl: "https://careers.acme.example/jobs/123",
  applicationLink: null,
  suitabilityScore: 80,
};
const jobOps: JobOpsApi = {
  login: async () => ({ token: "good", expiresIn: 3600 }),
  me: async (t) => {
    if (t === "good") return { id: "u1", username: "me", isSystemAdmin: true };
    throw new JobOpsError(401, "UNAUTHORIZED", "nope");
  },
  listJobs: async () => ({ jobs: [job], total: 1, revision: "r" }),
  getJob: async (_t, id) => {
    if (id !== "job-1") throw new JobOpsError(404, "NOT_FOUND", "no job");
    return { ...job, location: "Bengaluru", jobDescription: "x" };
  },
  updateJob: async () => {},
  addNote: async () => {},
  markApplied: async () => {},
  skipJob: async () => {},
  getPdf: async () => new Uint8Array(),
  getDesignResume: async () => fakeDesignResume,
};

let close: (() => void) | undefined;
afterEach(() => close?.());

async function start(reply: () => unknown) {
  const create = vi.fn<MessagesApi["create"]>(
    async () =>
      ({
        model: "claude-sonnet-5-5",
        stop_reason: "end_turn",
        content: [{ type: "text", text: JSON.stringify(reply()) }],
        usage: { input_tokens: 2_000, output_tokens: 80 },
      }) as unknown as Anthropic.Message,
  );
  const server = createApp({
    jobOps,
    db: openStore(":memory:"),
    authCacheSeconds: 60,
    claude: {
      messages: { create },
      mapModel: "claude-haiku-5-5",
      draftModel: "claude-sonnet-5-5",
    },
  }).listen(0);
  await new Promise((r) => server.once("listening", r));
  close = () => server.close();
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: "Bearer good",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json()) as any };
  };
  return { call, create };
}

describe("Claude's steps for a field, and the recipes they become", () => {
  it("steps come back checked; your answer is masked in the trail; unusable steps are refused", async () => {
    let reply: unknown = {
      steps: [
        { action: "click", value: ".select__control" },
        { action: "type", value: "Bengaluru" },
        { action: "wait", value: "500" },
        { action: "pick", value: "Bengaluru, Karnataka" },
      ],
      why: "A searchable dropdown",
    };
    const { call, create } = await start(() => reply);
    const ask = {
      label: "Current location",
      wanted: "Bengaluru",
      html: '<div class="select__control"><input data-ac-target="1"></div>',
      failure: "No choice matching",
    };
    const acted = await call("POST", "/plans/job-1/act", ask);
    expect(acted.status).toBe(200);
    expect(acted.json.data.steps).toHaveLength(4);
    const prompt = String(create.mock.calls[0]?.[0].messages[0]?.content);
    expect(prompt).toContain('data-ac-target="1"');
    expect(create.mock.calls[0]?.[0].model).toBe("claude-sonnet-5-5");

    const trail = (await call("GET", "/trace/jobs/job-1")).json.data.events;
    const act = trail.find((e: any) => e.kind === "act");
    expect(JSON.stringify(act.data.steps)).not.toContain('Bengaluru"');
    expect(act.data.steps[1].value).toBe("{value}");

    // A key that isn't allowed: nothing is run.
    reply = { steps: [{ action: "press", value: "F5" }], why: "reload" };
    expect((await call("POST", "/plans/job-1/act", ask)).status).toBe(422);
    expect(
      (await call("POST", "/plans/job-1/act", { label: "x" })).status,
    ).toBe(400);
  });

  it("a page the site refused: fixes come back only for fields and choices it has, without invented claims", async () => {
    const { call, create } = await start(() => ({
      fixes: [
        { ref: "sponsor", value: "no" },
        { ref: "phone", value: "+91 98765 43210" },
        { ref: "sponsor", value: "Maybe" },
        { ref: "elsewhere", value: "x" },
        { ref: "about", value: "I led 400 engineers at Initech." },
      ],
      why: "Two fields were wrong",
    }));
    const field = (ref: string, kind: string, shown = "", options: string[] = []) => ({ ref, label: ref, kind, required: true, options, shown });
    const page = {
      errors: ["sponsor is required", "phone is not valid"],
      fields: [field("sponsor", "select", "Select One", ["Yes", "No"]), field("phone", "text", "9876543210"), field("about", "textarea")],
    };
    const res = await call("POST", "/plans/job-1/repair", page);
    expect(res.status).toBe(200);
    expect(res.json.data.fixes).toEqual([
      { ref: "sponsor", value: "No" },
      { ref: "phone", value: "+91 98765 43210" },
    ]);
    expect(String(create.mock.calls[0]?.[0].messages[0]?.content)).toContain("phone is not valid");
    // Values stay out of the trail.
    const trail = (await call("GET", "/trace/jobs/job-1")).json.data.events;
    expect(JSON.stringify(trail.find((e: any) => e.kind === "repair"))).not.toContain("98765");
    expect((await call("POST", "/plans/job-1/repair", { ...page, errors: [] })).status).toBe(400);
  });

  it("a recipe is kept per site and question, with how often it worked", async () => {
    const { call } = await start(() => ({ steps: [], why: "" }));
    const steps = [
      { action: "click", value: ".select__control" },
      { action: "type", value: "{value}" },
      { action: "press", value: "Enter" },
    ];
    const host = "careers.acme.example";
    await call("POST", "/recipes", {
      host,
      label: "Current location *",
      steps,
      ok: true,
      jobId: "job-1",
    });
    await call("POST", "/recipes", {
      host,
      label: "current location",
      steps,
      ok: true,
    });
    await call("POST", "/recipes", {
      host,
      label: "Current location",
      steps,
      ok: false,
    });
    const recipes = (await call("GET", `/recipes?host=${host}`)).json.data;
    expect(recipes).toEqual([
      expect.objectContaining({
        labelKey: "current location",
        steps,
        worked: 2,
        failed: 1,
      }),
    ]);
    expect(
      (await call("GET", "/recipes?host=other.example")).json.data,
    ).toEqual([]);
    expect((await call("GET", "/recipes?host=bad host!")).status).toBe(400);
  });
});

describe("Keka's form (Zono)", () => {
  const resume = resumeFacts(fakeDesignResume);
  const block = { id: "Experience Details-0", heading: "Experience Details" };
  const page: WorkdayPage = {
    system: "generic",
    step: "/careers/applyjob/4314 · SDE III, Backend",
    addable: ["Experience Details", "Education Details"],
    fields: [
      field("#companyName_0", "Company Name", "text", { block }),
      field("#designation_0", "Job Title", "text", { block }),
      field("#experienceDateOfJoining_0", "Date of Joining", "date", { block }),
      field("#experienceDateOfRelieving_0", "Date of Relieving", "date", { block }),
      field("#hike", "Last Hike", "date"),
    ],
  };
  const plan = buildPlan({
    schema: parseGenericPage(page, "Engineer", resume),
    resume,
    bank: new Map([...bank, ["comp.last_hike", "2025-04-01"]]),
  });
  const of = (ref: string) => plan.entries.find((e) => e.ref === ref);

  it("Date of Joining / Relieving are the job's start and end (month/year, as before)", () => {
    expect(of("#companyName_0")?.value).toBe("Acme");
    expect(of("#experienceDateOfJoining_0")?.value).toBe("09/2023");
    // Acme is current: no end date.
    expect(of("#experienceDateOfRelieving_0")?.status).toBe("skip");
  });

  it("Last Hike is your saved date of your last hike", () => {
    expect(of("#hike")).toMatchObject({ status: "fill", value: "2025-04-01" });
  });

  it("an empty section the page offers to add gets your degrees", async () => {
    const { blocksToAdd } = await import("../src/plan/history-blocks.js");
    expect(blocksToAdd(page.fields, resume, page.addable)).toEqual([
      { section: "Experience Details", count: 1 },
      { section: "Education Details", count: 2 },
    ]);
    // Without the page offering it, nothing for education (as before).
    expect(blocksToAdd(page.fields, resume)).toEqual([
      { section: "Experience Details", count: 1 },
    ]);
  });

  it("a field asking for days, planned with a date: the days from today to it", async () => {
    const { daysForDateAnswers } = await import("../src/plan/planner.js");
    const entry = {
      ref: "#availability",
      label: "Available To Join (in days)",
      section: "main" as const,
      type: "text" as const,
      required: true,
      actionClass: "auto" as const,
      status: "fill" as const,
      value: "2026-11-20",
      optionValues: null,
      source: "bank:work.earliest_start_date",
    };
    const [days] = daysForDateAnswers([entry], new Date(2026, 9, 31));
    expect(days?.value).toBe("20");
    // A date field isn't touched; a date already past is 0 days.
    expect(daysForDateAnswers([{ ...entry, label: "Start date" }], new Date(2026, 9, 31))[0]?.value).toBe("2026-11-20");
    expect(daysForDateAnswers([entry], new Date(2026, 11, 1))[0]?.value).toBe("0");
  });
});

describe("entries the page shows as cards already (SmartRecruiters reads your resume into them)", () => {
  it("count as filled: no Add for them, and their jobs aren't given to a blank block", async () => {
    const { blocksToAdd, cardsOnPage } = await import("../src/plan/history-blocks.js");
    const resume = resumeFacts(fakeDesignResume);
    const cards = cardsOnPage(
      [
        { heading: "Experience", text: "Edit experience Designer Beta · Designer Beta 2019 - 2021" },
        { heading: "Experience", text: "Edit experience Lead Acme · Lead Acme 2021 - Present" },
        { heading: "Education", text: "Edit education · Some Institute of Technology 2015" },
      ],
      resume,
    );
    expect(cards.count).toEqual({ experience: 2, education: 1 });
    expect([...cards.used.experience].sort()).toEqual([0, 1]);
    expect([...cards.used.education]).toEqual([0]);
    // A blank job form opened beside the cards: nothing more to add.
    expect(blocksToAdd(jobBlock("o1", 1), resume, [], cards.count)).toEqual([]);
    // Without the cards (as before): one more job was added.
    expect(blocksToAdd(jobBlock("o1", 1), resume)).toEqual([
      { section: "Professional Experience", count: 1 },
    ]);
  });

  it("a card that names no job on your resume takes the first not taken", async () => {
    const { cardsOnPage } = await import("../src/plan/history-blocks.js");
    const resume = resumeFacts(fakeDesignResume);
    const cards = cardsOnPage(
      [{ heading: "Work history", text: "Edit · Something Else 2020" }],
      resume,
    );
    expect([...cards.used.experience]).toEqual([0]);
  });
});
