// @vitest-environment jsdom
import { expect, it } from "vitest";
import { changedBySite } from "../src/fill/controller";
import { GenericDriver } from "../src/fill/generic-driver";

/**
 * Microsoft takes the resume on its first page, reads the form's answers from it, and shows it on
 * the next one picked in a list. Attached there again, it was read again and the fields changed.
 */
const NAME = "Ada_Lovelace_Resume.pdf";
const entry = (ref: string) => ({ ref, label: "Upload your resume", type: "file", source: "jobops:tailored-pdf", value: "x" });

function run() {
  const resume = { base64: btoa("%PDF-1.4"), name: NAME };
  const attached: string[] = [];
  // A new driver per page, as after a page change; the run's resume stays the same.
  const fill = (html: string, ref: string) => {
    document.body.innerHTML = html;
    const frame = {
      $eval: async (s: string, fn: (el: Element, ...a: unknown[]) => unknown, ...a: unknown[]) => {
        const el = document.querySelector(s);
        if (!el) throw new Error("none");
        return fn(el, ...a);
      },
      $: async () => null,
      evaluate: async () => true,
    };
    const driver = Object.assign(Object.create(GenericDriver.prototype) as object, {
      frame, page: {}, doneOnPage: new Set<string>(), pageKey: (k: string) => `${html.length} ${k}`,
      attachFile: async (r: string) => (attached.push(r), { ok: true, result: "attached" }), openUpload: async () => undefined,
    }) as unknown as GenericDriver;
    return driver.fill(entry(ref) as never, "x", resume as never);
  };
  return { fill, attached };
}
const FIRST = '<form><input type="file" id="first"></form>';
const LIST = `<fieldset><div><input role="combobox" value="${NAME}"></div><div><div><div><div><div><input type="file" id="again"></div></div></div></div></div></fieldset>`;

it("isn't attached again where the site already shows it", async () => {
  const { fill, attached } = run();
  await fill(FIRST, "#first");
  expect(await fill(LIST, "#again")).toMatchObject({ ok: true, result: expect.stringMatching(/already here/) });
  expect(attached).toEqual(["#first"]);
});

it("is attached where the site doesn't show it, another upload does, or only an old run put it there", async () => {
  const { fill, attached } = run();
  await fill(LIST, "#again");
  await fill('<fieldset><input type="file" id="empty"></fieldset>', "#empty");
  await fill(`<form><div>${NAME}<input type="file" id="parse"></div><div><div><div><div><div><input type="file" id="real"></div></div></div></div></div></form>`, "#real");
  expect(attached).toEqual(["#again", "#empty", "#real"]);
});

it("knows a text the site replaced from one it only wrote its own way", () => {
  const step = (value: string, source = "resume:experience.0.title", type = "text") => ({ value, entry: { type, source } }) as never;
  expect(changedBySite(step("Senior Engineer"), "Chennai, Tamil Nadu")).toBe(true);
  expect(changedBySite(step("Chennai", "bank:location.city"), "Chennai, Tamil Nadu, India")).toBe(false);
  expect(changedBySite(step("+1 555 010 0199", "bank:identity.phone"), "(555) 010-0199")).toBe(false);
  expect(changedBySite(step("2020-01-02", "bank:x"), "02 Jan 2020")).toBe(false);
  expect(changedBySite(step("Because I like it", "claude:draft"), "Something else")).toBe(false);
  expect(changedBySite(step("Ada"), "")).toBe(false);
});
