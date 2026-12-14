import { describe, expect, it } from "vitest";
import { okToDialog } from "../src/unattended/dialogs";

describe("okToDialog", () => {
  it("OK to a notice, to leaving a page and to going on", () => {
    expect(okToDialog("alert", "Your session was extended")).toBe(true);
    expect(okToDialog("beforeunload", "")).toBe(true);
    expect(okToDialog("confirm", "Are you sure you want to submit?")).toBe(true);
  });
  it("Cancel to what undoes the application, a typed answer, and a promise that's yours", () => {
    expect(okToDialog("confirm", "Withdraw your application?")).toBe(false);
    expect(okToDialog("confirm", "All your changes will be lost. Continue?")).toBe(false);
    expect(okToDialog("prompt", "Your name?")).toBe(false);
    expect(okToDialog("confirm", "I confirm no AI was used in this application")).toBe(false);
  });
});
