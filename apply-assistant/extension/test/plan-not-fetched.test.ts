import { describe, expect, it, vi } from "vitest";
import { ApiError, type ApplyClient } from "../src/lib/api";
import { storedPlan } from "../src/fill/stored-plan";

/**
 * An Ashby job matched only just now was run before its form was fetched: the server answered
 * the plan with 409 NOT_PLANNABLE, the run never started and the job was held as "The form
 * couldn't be opened or read". No stored form now means the page's own form is read instead;
 * every other failure still stops the start as before.
 */

const rejecting = (error: unknown): Pick<ApplyClient, "plan"> => ({
  plan: vi.fn(async () => Promise.reject(error)),
});

describe("the plan from a system's stored form", () => {
  it("is used when the server has one", async () => {
    const entries = [{ ref: "_systemfield_name", label: "Name" }];
    const client = { plan: vi.fn(async () => ({ schemaHash: "h", entries })) };
    await expect(storedPlan(client, "job-1")).resolves.toEqual({ entries });
    expect(client.plan).toHaveBeenCalledWith("job-1");
  });

  it("a form not fetched yet is no failure: the page is read instead, and why is kept", async () => {
    const client = rejecting(
      new ApiError(409, "NOT_PLANNABLE", "The Ashby form hasn't been fetched yet"),
    );
    await expect(storedPlan(client, "job-2")).resolves.toEqual({
      missing: "The Ashby form hasn't been fetched yet",
    });
  });

  it("any other failure still stops the start", async () => {
    for (const error of [
      new Error("network down"),
      new ApiError(500, "INTERNAL", "boom"),
      new ApiError(404, "JOB_NOT_FOUND", "Job Ops has no job with that id"),
      new ApiError(409, "RUN_CONFLICT", "another run is open"),
    ])
      await expect(storedPlan(rejecting(error), "job-3")).rejects.toBe(error);
  });
});
