// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readOnward } from "../src/unattended/page-parts";

/**
 * An embedded careers form whose own send button is worded like a job page's Apply ("Apply for this
 * position"): found as the page's Submit once something is filled before it, so the page isn't held
 * for having no button. A job page's own Apply, before the form or with nothing filled, never is.
 */

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const size = this.closest("[hidden]") ? 0 : 200;
    return { width: size, height: size } as DOMRect;
  });
});
afterEach(() => vi.restoreAllMocks());

const read = (html: string) => {
  document.body.innerHTML = html;
  return readOnward();
};
const marked = () => document.querySelector("[data-ac-send]")?.textContent ?? null;
const FIELDS = `<label>First name <input id="first" value="Ada"></label><label>Email <input id="email" type="email" value="ada@example.com"></label>`;

describe("readOnward: a form's own button worded like Apply", () => {
  it("a filled form whose own button reads Apply for this position is sent by it, as a Submit", () => {
    expect(read(`<form>${FIELDS}<button type="submit">Apply for this position</button></form>`)).toMatchObject({
      kind: "submit",
      text: "Apply for this position",
      disabled: false,
    });
    expect(marked()).toBe("Apply for this position");
    // Also with no <form> around it, past the filled fields.
    expect(read(`<div>${FIELDS}</div><div><button type="button">APPLY FOR THIS JOB</button></div>`)).toMatchObject({ kind: "submit" });
    expect(marked()).toBe("APPLY FOR THIS JOB");
  });

  it("a job page's Apply before the form, or one with nothing filled, isn't taken", () => {
    expect(read(`<button type="button">Apply for this job</button><form>${FIELDS}</form>`)).toBeNull();
    expect(read(`<form><input id="first"><input id="email" type="email"><button>Apply for this position</button></form>`)).toBeNull();
    expect(marked()).toBeNull();
  });

  it("behind an open dialog it isn't clicked, and a Next or Submit still comes first", () => {
    expect(
      read(
        `<main><form>${FIELDS}<button>Apply for this role</button></form></main>
         <div role="dialog" aria-modal="true"><p>Reading your resume...</p></div>`,
      ),
    ).toBeNull();
    expect(read(`<form>${FIELDS}<button>Apply for this position</button><button>Submit application</button></form>`)).toMatchObject({ kind: "submit", text: "Submit application" });
    expect(read(`<form>${FIELDS}<button>Apply for this position</button><button>Next</button></form>`)).toMatchObject({ kind: "next", text: "Next" });
  });
});
