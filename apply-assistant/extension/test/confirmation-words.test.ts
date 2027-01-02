import { expect, it } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";

/** GE HealthCare's page after Submit says "You have succesfully applied for …", spelled so: it was saved as unconfirmed. */

const saysSubmitted = (text: string) => {
  const frame = {
    detached: false,
    evaluate: async (_: unknown, pattern: string) => new RegExp(pattern, "i").test(text),
  };
  return Object.assign(Object.create(GenericDriver.prototype), { page: { frames: () => [frame] } }).submitted();
};

it("a confirmation counts however its 'successfully' is spelled", async () => {
  expect(await saysSubmitted("Last step.... You have succesfully applied for Engineer (R1)")).toBe(true);
  expect(await saysSubmitted("You have successfully applied for Engineer")).toBe(true);
  expect(await saysSubmitted("Your application was succesfully submitted")).toBe(true);
  expect(await saysSubmitted("You have not applied for this job. Last step: review")).toBe(false);
});
