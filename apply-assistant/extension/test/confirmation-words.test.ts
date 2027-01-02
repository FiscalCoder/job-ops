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

it("Zoho's thanks after Submit counts, a promise before it doesn't", async () => {
  expect(await saysSubmitted("Success!\nThank you. We will get back to you soon...\nOk")).toBe(true);
  expect(await saysSubmitted("Fill in the form and we will get back to you soon")).toBe(false);
});

it("a confirmation counts however its 'successfully' is spelled", async () => {
  expect(await saysSubmitted("Last step.... You have succesfully applied for Engineer (R1)")).toBe(true);
  expect(await saysSubmitted("You have successfully applied for Engineer")).toBe(true);
  expect(await saysSubmitted("Your application was succesfully submitted")).toBe(true);
  expect(await saysSubmitted("You have not applied for this job. Last step: review")).toBe(false);
});
