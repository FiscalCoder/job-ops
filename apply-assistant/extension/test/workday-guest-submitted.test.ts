import { describe, expect, it } from "vitest";
import { guestApplied, WorkdayDriver } from "../src/fill/workday-driver";

/**
 * After a guest's Submit, Workday goes back to the career site with the new application's id in
 * the address and may show only a box offering an account (its Password required): that is the
 * confirmation, not a page that refused the application.
 */

const HOME = "https://example.wd1.myworkdayjobs.com/en-US/Example_Careers";

/** A Workday driver on a page at `url` whose frames show no confirmation words. */
const driverAt = (url: string) => {
  const driver = Object.create(WorkdayDriver.prototype) as WorkdayDriver;
  Object.assign(driver, { page: { url: () => url, frames: () => [] } });
  return driver;
};

describe("Workday's landing after a guest's Submit", () => {
  it("reads as submitted by the application's id in the address", async () => {
    expect(await driverAt(`${HOME}?Job_Application_ID=0123abcd`).submitted()).toBe(true);
  });

  it("not on the application itself, nor without the id", async () => {
    expect(await driverAt(HOME).submitted()).toBe(false);
    expect(await driverAt(`${HOME}/job/Example-City/Engineer_R1/apply/applyManually`).submitted()).toBe(false);
    expect(guestApplied(`${HOME}/job/Example-City/Engineer_R1/apply?Job_Application_ID=0123abcd`)).toBe(false);
    expect(guestApplied(`${HOME}?Job_Application_ID=`)).toBe(false);
    expect(guestApplied("not a url")).toBe(false);
  });
});
