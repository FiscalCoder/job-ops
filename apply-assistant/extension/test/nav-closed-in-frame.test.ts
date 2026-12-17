import { describe, expect, it } from "vitest";
import type { NavPage } from "../src/autopilot/nav-page";
import { readFrames } from "../src/autopilot/navigator";

/**
 * A company's careers page that embeds a hosted posting widget in a frame: when the posting is
 * removed, only the frame says so ("Position Not found..."), the company's page around it says
 * nothing. The page reads as closed in those words, so it expires instead of going to Claude.
 */

const read = (over: Partial<NavPage> = {}): NavPage => ({
  url: "https://careers.acme.example/jobs/backend-developer",
  title: "Backend Developer | Acme",
  closed: null,
  form: false,
  login: false,
  apply: [],
  outline: "",
  text: "",
  fingerprint: "",
  embeds: [],
  ...over,
});

/** A page whose frames each read as given (null: the frame couldn't be read). */
function pageOf(main: NavPage, ...children: (NavPage | null)[]) {
  const frame = (r: NavPage | null) => ({
    evaluate: async () => {
      if (!r) throw new Error("detached frame");
      return r;
    },
    childFrames: () => [],
  });
  const top = { ...frame(main), childFrames: () => children.map(frame) };
  return { mainFrame: () => top } as unknown as Parameters<typeof readFrames>[0];
}

const company = read({ text: "Acme · About · Careers · Contact" });
const gone = read({
  url: "https://widget.example/jobs/1/apply?embedded=true",
  closed: "Position Not found",
  text: "Position Not found... Go to Acme main page",
});

describe("a removed posting said only in its frame", () => {
  it("the frame's closed words are the page's", async () => {
    const got = await readFrames(pageOf(company, read({ url: "https://ads.example/" }), gone));
    expect(got?.info.closed).toBe("Position Not found");
    expect(got?.info.form).toBe(false);
  });

  it("the company's own closed words still come first", async () => {
    const got = await readFrames(pageOf(read({ closed: "job is no longer available" }), gone));
    expect(got?.info.closed).toBe("job is no longer available");
  });

  it("an Apply button anywhere keeps the page open", async () => {
    const open = read({ apply: [{ ref: "e3", text: "Apply now" }] });
    const got = await readFrames(pageOf(open, gone));
    expect(got?.info.closed).toBeNull();
    expect(got?.info.apply).toEqual([{ ref: "0:e3", text: "Apply now" }]);
  });

  it("no closed words in any frame: not closed", async () => {
    const got = await readFrames(pageOf(company, null, read({ url: "https://widget.example/" })));
    expect(got?.info.closed).toBeNull();
  });
});
