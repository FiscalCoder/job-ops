// @vitest-environment node
import { expect, it, vi } from "vitest";
import { RunController } from "../src/fill/controller";

/**
 * Oracle answered Submit with "1 issue that needs to be fixed before you can submit": nothing was
 * sent, yet it was saved as maybe sent, which is never tried again.
 */

async function held(reason: string, sent: boolean) {
  const attempt = vi.fn(async () => true);
  const run = Object.assign(Object.create(RunController.prototype), {
    unattended: { attempt },
    sent,
    runId: "run-1",
    trace: { event: vi.fn() },
    clearTimer: () => undefined,
    dispatch: () => undefined,
  });
  await run.hold(reason);
  return (attempt.mock.calls as unknown[][])[0]?.[1];
}

it("a Submit the site says it can't take yet is on hold, not maybe sent", async () => {
  expect(await held("The page says: You have 1 issue that needs to be fixed before you can submit your application.", true)).toBe("held");
  expect(await held("The page says: You have 3 issues that need to be fixed before you can submit your application.", true)).toBe("held");
});

it("any other end after Submit may have been sent, and stays unconfirmed", async () => {
  for (const reason of ["No confirmation after Submit", "The page says: Something went wrong", "The form shows a captcha", "The site refused the page: 1 error found"])
    expect(await held(reason, true)).toBe("unconfirmed");
  expect(await held("The page says: First name is required", false)).toBe("held");
});
