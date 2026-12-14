import { expect, it, vi } from "vitest";
import { RunController } from "../src/fill/controller";

// Claude's read of the page came back while a field was getting ready, and a second filler
// typed into the same form (a live run, 2026-12-14).
it("a field being made ready holds off a second filler", async () => {
  const fills = vi.fn();
  const run = Object.assign(Object.create(RunController.prototype), {
    busy: false,
    movedTo: () => new Promise((resolve) => setTimeout(() => resolve("next page"), 20)),
    nextPage: fills,
  });
  await Promise.all([run.fill({}), run.fill({})]);
  expect(fills).toHaveBeenCalledTimes(1);
});
