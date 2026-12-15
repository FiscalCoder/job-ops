// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readOnward } from "../src/unattended/page-parts";

/** A Submit behind an open dialog takes no click: it isn't marked, so the page is held, never "sent". */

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
const JOB_PAGE = `<h1>Example Engineer</h1><p>About the role</p><button type="button">Apply</button>`;

describe("readOnward with a dialog open", () => {
  it("a sign-in dialog over the job's page: its Apply behind isn't the page's Submit", () => {
    expect(
      read(
        `<div id="app" aria-hidden="true">${JOB_PAGE}</div>
         <div role="dialog"><p>Login here</p><form><input name="id" placeholder="Email or Mobile Number" value="ada@example.com"><button type="button">Get OTP</button></form></div>`,
      ),
    ).toBeNull();
    expect(marked()).toBeNull();
  });

  it("a modal dialog still busy (an upload being read): the Apply now behind it isn't clicked", () => {
    expect(
      read(
        `<main>${JOB_PAGE.replace("Apply", "Apply now")}</main>
         <div role="dialog" aria-modal="true"><p>Upload your resume to apply</p><p>Reading your resume...</p><button type="button">Previous</button></div>`,
      ),
    ).toBeNull();
    expect(marked()).toBeNull();
  });

  it("a form inside the dialog is sent by its own Submit, as before", () => {
    expect(
      read(
        `<div aria-hidden="true">${JOB_PAGE}</div>
         <div role="dialog" aria-modal="true"><form><input name="name"><input name="email"><button>Submit application</button></form></div>`,
      ),
    ).toMatchObject({ kind: "submit", text: "Submit application" });
    expect(marked()).toBe("Submit application");
  });

  it("a cookie banner, a closed dialog or no dialog at all change nothing", () => {
    const form = `<form><input name="a"><button>Submit</button></form>`;
    expect(read(`${form}<div role="dialog" aria-modal="true"><p>We use cookies.</p><button>Reject all</button></div>`)).toMatchObject({ kind: "submit", text: "Submit" });
    expect(read(`${JOB_PAGE}<div role="dialog" aria-modal="true" hidden><button>Get OTP</button></div>`)).toMatchObject({ kind: "submit", text: "Apply" });
    expect(read(`<div role="dialog"><p>Chat with us</p></div>${form}`)).toMatchObject({ kind: "submit", text: "Submit" });
    expect(marked()).toBe("Submit");
  });

  it("a phone field's country list left open beside the form: its Submit, which a click still reaches, is kept", () => {
    document.body.innerHTML = `<form><input name="phone"><div role="dialog" aria-modal="true"><ul role="listbox"><li role="option">India (+91)</li></ul></div><button>Submit application</button></form>`;
    const submit = document.querySelector("button");
    const hit = vi.fn((): Element | null => submit);
    Object.defineProperty(document, "elementFromPoint", { value: hit, configurable: true });
    try {
      expect(readOnward()).toMatchObject({ kind: "submit", text: "Submit application" });
      expect(marked()).toBe("Submit application");
      // The same dialog over the whole page, taking the click: held.
      hit.mockImplementation(() => document.querySelector("li"));
      expect(readOnward()).toBeNull();
    } finally {
      Reflect.deleteProperty(document, "elementFromPoint");
    }
  });
});
