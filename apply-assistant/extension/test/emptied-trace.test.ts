// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { RunController } from "../src/fill/controller";
import { describeEmptied, readEmptied } from "../src/fill/emptied";

/**
 * Two dropdowns of a questionnaire, both "set to" their answer, read empty at review and held a
 * filled page as "is empty again"; nothing recorded what the fields were like then. Now told once
 * per page: whether the ref still finds the field, what its box holds, its list and what's beside it.
 */

const EMPTY = (label: string) => `${label} is empty again: check it on the page`;

function reviewing(problems: string[], read: unknown) {
  const events: [string, string, unknown][] = [];
  const reads: string[] = [];
  const frame = {
    evaluate: async (fn: unknown, ref: string) => {
      if (fn !== readEmptied) return null;
      reads.push(ref);
      return typeof read === "function" ? read(ref) : read;
    },
  };
  const step = (seq: number, label: string, ref: string, state = "done", type = "text") => ({
    seq, state, value: "Example", entry: { label, ref, type },
  });
  const run = Object.assign(Object.create(RunController.prototype), {
    emptiedTraced: new Set<string>(),
    pageStep: "Example questions, step 2 of 4",
    problems,
    state: {
      steps: [
        step(1, "Example Question A", "#qa"),
        step(2, "Example Question B", "#qb"),
        step(3, "Example Question C", "#qc", "failed"),
        step(4, "Example Resume", "#qd", "done", "file"),
      ],
      cursor: 0,
    },
    driver: { where: () => ({ page: {}, frame }) },
    trace: { event: (kind: string, message: string, extra?: { data?: unknown }) => events.push([kind, message, extra?.data]) },
  });
  return { go: () => run.traceEmptied() as Promise<void>, events, reads };
}

const dropdown = {
  found: 1, tag: "input", type: "text", role: "combobox", shown: true, typed: 0, invalid: false,
  expanded: "false", list: { options: 3, picked: 1 }, beside: ["span.example-pill"],
};

describe("fields that read empty again at review", () => {
  it("tells what each emptied field is like, once per page", async () => {
    const { go, events, reads } = reviewing(
      ["Example Field X is required.", EMPTY("Example Question A"), EMPTY("Example Question B"), EMPTY("Example Question C")],
      (ref: string) => (ref === "#qa" ? dropdown : { ...dropdown, found: 0 }),
    );
    await go();
    await go();
    expect(reads).toEqual(["#qa", "#qb"]);
    expect(events.map(([kind]) => kind)).toEqual(["emptied"]);
    const [, message, data] = events[0] ?? [];
    expect(message).toContain(`"Example Question A": field input text combobox; 0 character(s) in its box; its list has 3 option(s), 1 marked picked`);
    expect(message).toContain("beside it: span.example-pill");
    expect(message).toContain(`"Example Question B": its ref finds nothing now (drawn again or gone)`);
    expect(data).toMatchObject({ page: "Example questions, step 2 of 4", fields: [{ ref: "#qa" }, { ref: "#qb" }] });
  });

  it("adds nothing when no field is empty again, or the page can't be read", async () => {
    const none = reviewing(["Example Field X is required."], dropdown);
    await none.go();
    expect(none.events).toEqual([]);
    expect(none.reads).toEqual([]);
    const unread = reviewing([EMPTY("Example Question A")], () => Promise.reject(new Error("detached Frame")));
    await unread.go();
    expect(unread.events).toEqual([]);
  });
});

describe("readEmptied: inside the page", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("reads a dropdown whose box is empty while its pick shows beside it", () => {
    document.body.innerHTML = `
      <div class="example-field"><label for="q1">Example Question A</label>
        <div class="example-select"><span class="example-pill">Example Choice</span>
          <input id="q1" type="text" role="combobox" aria-controls="q1-list" aria-expanded="false" aria-invalid="true" value="">
        </div></div>
      <ul id="q1-list" role="listbox"><li role="option" aria-selected="true">Example Choice</li><li role="option">Other</li></ul>
      <div><input id="q2" type="text"></div>`;
    const seen = readEmptied("#q1");
    expect(seen).toMatchObject({ found: 1, tag: "input", type: "text", role: "combobox", typed: 0, invalid: true, expanded: "false" });
    expect(seen?.list).toEqual({ options: 2, picked: 1 });
    expect(seen?.beside).toEqual(expect.arrayContaining(["span.example-pill", "label"]));
    // Never what the page shows as an answer: only names of parts.
    expect(JSON.stringify(seen)).not.toContain("Example Choice");
    expect(describeEmptied([{ label: "Example Question A", seen }])).toContain("the page marks it invalid");
  });

  it("says when the ref finds nothing, and can't read a ref that isn't a selector", () => {
    document.body.innerHTML = `<input id="other">`;
    expect(readEmptied("#gone")).toMatchObject({ found: 0 });
    expect(readEmptied("#[bad")).toBeNull();
    expect(describeEmptied([{ label: "Example Question B", seen: null }])).toBe(
      `Read empty again at review: "Example Question B" couldn't be read`,
    );
  });
});
