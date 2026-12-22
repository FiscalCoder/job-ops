// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { codeBoxes, type CodePage, describeCodePage, readCodePage } from "../src/fill/code-page";
import { RunController } from "../src/fill/controller";
import { readWall } from "../src/unattended/page-parts";

/**
 * A code typed into an embedded form's boxes, then sent, left the page as it was until the run
 * held ("The code the site emailed didn't arrive"): nothing told whether the typing landed or
 * the click on its button did. The hold now says what the code page shows (never the code).
 */

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const CODE_PAGE = `<p>A security code was sent to your email.</p>${[1, 2, 3, 4, 5, 6]
  .map((n) => `<input maxlength="1" data-ac-wall="code" aria-label="Security code character ${n}">`)
  .join("")}<button data-ac-wall="submit">Submit application</button>`;

it("counts the boxes typed in, never what they hold, and tells what a click on the button reaches", () => {
  document.body.innerHTML = CODE_PAGE;
  const boxes = [...document.querySelectorAll("input")];
  for (const [i, box] of boxes.slice(0, 4).entries()) box.value = "7Q3X".charAt(i);
  const button = document.querySelector("button")!;
  vi.spyOn(button, "getBoundingClientRect").mockReturnValue({ left: 100, top: 300, width: 120, height: 40 } as DOMRect);
  const banner = document.createElement("div");
  banner.id = "consent";
  document.body.append(banner);
  document.elementFromPoint = () => button;
  const reached = codeBoxes();
  expect(reached).toMatchObject({ boxes: 6, filled: 4, button: "Submit application", disabled: false, hit: "button", x: 160, y: 320 });
  expect(JSON.stringify(reached)).not.toMatch(/7Q3X|"7"|"Q"/);
  document.elementFromPoint = () => banner;
  expect(codeBoxes().hit).toBe("div#consent");
});

it("reads the code page in an embedded form, with what covers its button on the page around it", async () => {
  const state = { boxes: 8, filled: 8, button: "Submit application", disabled: false, hit: "button", x: 40, y: 700, focused: true, visibility: "visible", message: "" };
  const main = { url: () => "https://careers.acme.example/openings/1", evaluate: async () => ({ kind: null, message: "" }), childFrames: () => [frame] };
  const frame = {
    url: () => "https://boards.board.example/acme/job_app?for=acme",
    evaluate: async (fn: unknown) => (fn === readWall ? { kind: "code", message: "" } : fn === codeBoxes ? state : null),
    frameElement: async () => ({ evaluate: async (_fn: unknown, x: number, y: number) => (x === 40 && y === 700 ? "div#consent.cookie-bar" : "frame") }),
  };
  const read = await readCodePage({ mainFrame: () => main } as never);
  expect(read).toMatchObject({ host: "boards.board.example", embedded: true, filled: 8, around: "div#consent.cookie-bar" });
  expect(describeCodePage(read!)).toBe(
    'Code page still showing on a form embedded in the page, from boards.board.example: 8 of 8 box(es) typed in; "Submit application", covered by div#consent.cookie-bar on the page around the form',
  );
});

it("says when the typing didn't land, or the button is greyed out", () => {
  const base: CodePage = { boxes: 8, filled: 0, button: "Submit application", disabled: false, hit: "button", x: 1, y: 1, focused: false, visibility: "visible", message: "", host: "careers.acme.example", embedded: false, around: null };
  expect(describeCodePage(base)).toBe(
    'Code page still showing on careers.acme.example: 0 of 8 box(es) typed in; "Submit application", a click on it reaches it; the form doesn\'t have the focus',
  );
  expect(describeCodePage({ ...base, filled: 8, disabled: true, focused: true, message: "Incorrect code" })).toBe(
    'Code page still showing on careers.acme.example: 8 of 8 box(es) typed in; "Submit application" greyed out, a click on it reaches it; it says "Incorrect code"',
  );
});

it("before a hold, a code page still showing is told; anything else adds nothing", async () => {
  const events: [string, string][] = [];
  const codeFrame = {
    url: () => "https://careers.acme.example/apply",
    evaluate: async (fn: unknown) =>
      fn === readWall
        ? { kind: "code", message: "" }
        : { boxes: 6, filled: 6, button: "Verify", disabled: false, hit: "button", x: 5, y: 5, focused: true, visibility: "visible", message: "" },
    childFrames: () => [],
  };
  const run = Object.assign(Object.create(RunController.prototype), {
    page: { mainFrame: () => codeFrame },
    trace: { event: (kind: string, message: string) => events.push([kind, message]) },
  });
  await run.traceCodePage();
  expect(events.map(([kind]) => kind)).toEqual(["code-page"]);
  expect(events[0]?.[1]).toContain("6 of 6 box(es) typed in");

  events.length = 0;
  run.page = { mainFrame: () => ({ ...codeFrame, evaluate: async () => ({ kind: "signin", message: "" }) }) };
  await run.traceCodePage();
  expect(events).toEqual([]);
});
