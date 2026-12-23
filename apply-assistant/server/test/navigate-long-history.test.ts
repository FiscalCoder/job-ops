import { describe, expect, it, vi } from "vitest";
import type { QuestionAnswerer } from "../src/claude/answerer.js";
import { fitHistory, type Navigator, type NavigateRequest, navigateRequest } from "../src/claude/navigate.js";
import type { JobOpsApi } from "../src/jobops/client.js";
import { createNavigateRoutes } from "../src/http/navigate-routes.js";
import { runAsUser } from "../src/store/owner.js";

/**
 * Autopilot's history line for a click on a link worded as its whole address (a redirect notice),
 * then where it led, runs past the 300 characters a step may have: the page is still read, with
 * the line cut, instead of the whole request being refused and the job held.
 */

// As the extension words it (navigator.ts): the link's words cut to 80, by cut to 80, the address cut to 120.
const target =
  "https://candidates-portal-tenant7-prod1.hr.cloud.example/candidate/experience/sites/S_1/job/3001/apply/email?src=board";
const by = "Claude (Redirect notice page; the link continues to the employer's application page for this job.)";
const longStep = `clicked 0:e1 "${target.slice(0, 80)}" (by ${by.slice(0, 80)}) → now on ${target.slice(0, 120)}`;

const page = {
  url: target,
  title: "Apply · Acme",
  outline: "e1 | input | Email address | \ne2 | button | Next | ",
  text: "Enter your email to apply.",
  history: ['clicked 0:e5 "Apply Now" (by plain code) → opened a new tab (https://careers.acme.example/r?n=1)', longStep],
  screenshot: { data: "aGVsbG8=", mediaType: "image/jpeg" as const },
};

/** The navigate route's handler, called as Express would, with what Claude was asked kept. */
async function post(body: unknown) {
  const next = vi.fn(async (_user: string, _job: string, _request: NavigateRequest) => ({
    action: "form" as const,
    ref: "",
    why: "The email page",
    cost: 0,
    spent: 0,
  }));
  const router = createNavigateRoutes({
    navigator: { next } as unknown as Navigator,
    answerer: {} as QuestionAnswerer,
    jobOps: {} as JobOpsApi,
  });
  // biome-ignore lint/suspicious/noExplicitAny: Express's router stack isn't typed
  const layer = (router as any).stack.find((l: any) => l.route?.path === "/plans/:jobId/navigate");
  const handle = layer.route.stack[0].handle as (req: unknown, res: unknown) => Promise<void>;
  const sent: { status: number; json: any } = { status: 0, json: null };
  const res = {
    status(code: number) {
      sent.status = code;
      return res;
    },
    json(value: unknown) {
      sent.json = value;
      return res;
    },
  };
  await runAsUser("u1", () => handle({ body, params: { jobId: "job-1" } }, res));
  return { ...sent, next };
}

describe("a step's line longer than a step may be", () => {
  it("still reads the page, with the long line cut, after a click on a link worded as its address", async () => {
    expect(longStep.length).toBeGreaterThan(300);
    expect(navigateRequest.safeParse(page).success).toBe(false);
    const res = await post(page);
    expect(res.status).toBe(200);
    expect(res.json.data).toMatchObject({ action: "form" });
    const asked = res.next.mock.calls[0]?.[2];
    expect(asked?.history).toEqual([page.history[0], longStep.slice(0, 300)]);
    expect(asked?.url).toBe(target);
  });

  it("keeps the last 12 steps of a longer history", async () => {
    const history = Array.from({ length: 15 }, (_, i) => `step number ${i + 1}`);
    const res = await post({ ...page, history });
    expect(res.status).toBe(200);
    expect(res.next.mock.calls[0]?.[2].history).toEqual(history.slice(3));
  });

  it("still refuses a page without its screenshot, however its history is", async () => {
    const res = await post({ ...page, screenshot: undefined });
    expect(res.status).toBe(400);
    expect(res.json.error.message).toBe("A page with its screenshot and outline is needed");
    expect(res.next).not.toHaveBeenCalled();
  });

  it("leaves anything that isn't a history as it was", () => {
    expect(fitHistory(null)).toBeNull();
    expect(fitHistory({ url: "x" })).toEqual({ url: "x" });
    expect(fitHistory({ history: [7, "a".repeat(400)] })).toEqual({ history: [7, "a".repeat(300)] });
  });
});
