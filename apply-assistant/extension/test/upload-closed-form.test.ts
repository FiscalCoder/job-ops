// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";

/**
 * Avature keeps the form with the file and its Continue closed until its own upload button is
 * used. Tesco's says only "From device", the field's own name: it wasn't found, and the run
 * stopped with "No Next or Submit button found".
 */

HTMLElement.prototype.checkVisibility = function () {
  return !(this as HTMLElement).closest("[hidden]");
};
HTMLElement.prototype.getBoundingClientRect = function () {
  const size = (this as HTMLElement).closest("[hidden]") ? 0 : 20;
  return { width: size, height: size, top: 0, left: 0, right: size, bottom: size } as DOMRect;
};
Object.defineProperty(HTMLElement.prototype, "offsetParent", {
  configurable: true,
  get() {
    return (this as HTMLElement).closest("[hidden]") ? null : document.body;
  },
});

async function opened(button: string, label: string) {
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 500 });
  document.body.innerHTML =
    `<a role="button" id="other">Apply with Indeed</a><a role="button" id="up">${button}</a>` +
    `<form id="methods" hidden><label for="cv">${label} *</label><input id="cv" type="file"><button type="submit">Continue</button></form>`;
  // The file went in already, though its form is closed.
  Object.defineProperty(document.querySelector("#cv"), "files", { value: [{ name: "r.pdf" }] });
  const clicked: string[] = [];
  const again: string[] = [];
  const frame = {
    evaluate: async (fn: (...a: unknown[]) => unknown, ...args: unknown[]) => fn(...args),
    click: async (css: string) => void clicked.push(document.querySelector(css)?.id ?? ""),
  };
  const driver = Object.assign(Object.create(GenericDriver.prototype), {
    frame,
    attachFile: async (ref: string) => (again.push(ref), { ok: true, result: "attached" }),
  });
  await driver.openUpload("#cv", { name: "r.pdf", base64: "" }, label);
  vi.useRealTimers();
  return { clicked, again };
}

it("the button named like the file field opens the form, and the file goes in again", async () => {
  expect(await opened("From device", "From device")).toEqual({ clicked: ["up"], again: ["#cv"] });
});

it("a button that says upload your resume still does", async () => {
  expect(await opened("Upload your resume", "Resume")).toEqual({ clicked: ["up"], again: ["#cv"] });
});

it("no other button is clicked", async () => {
  expect(await opened("Search jobs", "From device")).toEqual({ clicked: [], again: [] });
});
