// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readUploadConsent } from "../src/fill/upload-consent";

/** PayPal's (Eightfold) "Data Privacy Agreement", asked before it takes the resume (2027-01-01). */
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const size = this.closest("[hidden]") ? 0 : 200;
    return { width: size, height: size } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

const read = (inside: string, attrs = "") => {
  document.body.innerHTML = `<input type="file"><div role="dialog" aria-modal="true" ${attrs}>${inside}</div>`;
  return readUploadConsent();
};
const WORDS = "<p>I have read the Privacy Statement and acknowledge the terms and conditions</p>";
const BUTTONS = `<button aria-label="Close"></button><button>Cancel</button><button id="yes">I Agree</button>`;

describe("readUploadConsent", () => {
  it("marks the agree button of a privacy question", () => {
    expect(read(WORDS + BUTTONS)).toBe("I Agree");
    expect(document.querySelector("[data-ac-consent]")?.id).toBe("yes");
  });

  it("marks Confirm where that's how the privacy policy is agreed to (Applied Materials)", () => {
    const confirm = `<button aria-label="Close"></button><button>Cancel</button><button id="yes">Confirm</button>`;
    expect(read(`<p>You will also receive job recommendations by email.</p><p>Please confirm that you agree to the Data Privacy Policy.</p>${confirm}`)).toBe("Confirm");
    // Confirm of something that isn't an agreement, or that signs you up for marketing: left alone.
    expect(read(`<p>Remove your personal information?</p>${confirm}`)).toBeNull();
    expect(read(`<p>Please confirm that you agree to our privacy policy and newsletter.</p>${confirm}`)).toBeNull();
  });

  it("leaves alone anything else: hidden, about something else, marketing, a field, another choice", () => {
    expect(read(WORDS + BUTTONS, "hidden")).toBeNull();
    expect(read(`<p>Withdraw your application?</p>${BUTTONS}`)).toBeNull();
    expect(read(`<p>Privacy: get our newsletter</p>${BUTTONS}`)).toBeNull();
    expect(read(`${WORDS}<input>${BUTTONS}`)).toBeNull();
    expect(read(`${WORDS}${BUTTONS}<button>Sign in</button>`)).toBeNull();
    expect(document.querySelector("[data-ac-consent]")).toBeNull();
  });
});
