import { describe, expect, it } from "vitest";
import { WorkdayDriver } from "../src/fill/workday-driver";

/**
 * A Workday questionnaire read right after it appeared: its dropdowns' lists showed nothing in
 * time, so every choice list came back empty and a background-check consent found no 'agree'
 * choice (the application was held), though the same lists opened at the first click when filled.
 */

type Field = {
  ref: string;
  key: string;
  label: string;
  kind: string;
  required: boolean;
  options: string[];
};

const dropdown = (ref: string, label: string): Field => ({
  ref,
  key: ref,
  label,
  kind: "dropdown",
  required: true,
  options: [],
});

function fakeDriver(firstRead: Record<string, string[]>, again: string[]) {
  const driver = Object.create(WorkdayDriver.prototype) as WorkdayDriver;
  const reopened: string[] = [];
  const fields = [
    dropdown("primaryQuestionnaire--employee", "Are you currently an employee of Example Corp?"),
    dropdown(
      "primaryQuestionnaire--check",
      "I understand that my job offer, if any, will be conditional upon my successful completion of a background check.",
    ),
  ];
  Object.assign(driver as unknown as Record<string, unknown>, {
    frame: {
      $: async (selector: string) => ({ ref: /data-fkit-id="([^"]+)"/.exec(selector)?.[1] }),
    },
    page: { keyboard: { press: async () => undefined } },
    settledPage: async () => ({ step: "Application Questions", fields, sections: [] }),
    listChoices: async (button: { ref: string }) => firstRead[button.ref] ?? [],
    closeLists: async () => undefined,
    reopen: async (button: { ref: string }) => {
      reopened.push(button.ref);
    },
    openChoices: async () => ({ labels: again, handles: [] }),
  });
  return { driver, reopened };
}

describe("Workday dropdowns read with no choices", () => {
  it("are read once more, reopened, so a consent finds its 'agree' choice", async () => {
    const { driver, reopened } = fakeDriver(
      { "primaryQuestionnaire--employee": ["Yes - I am a Current Employee", "No - I am not a Current Employee"] },
      ["Select One", "Yes", "No"],
    );
    const page = await driver.readPage();
    expect(page.fields.find((f) => f.ref === "primaryQuestionnaire--check")?.options).toEqual(["Yes", "No"]);
    // A list read the first time isn't opened again.
    expect(page.fields.find((f) => f.ref === "primaryQuestionnaire--employee")?.options).toEqual([
      "Yes - I am a Current Employee",
      "No - I am not a Current Employee",
    ]);
    expect(reopened).toEqual(["primaryQuestionnaire--check"]);
  });

  it("stay empty when the list still shows nothing", async () => {
    const { driver, reopened } = fakeDriver({}, []);
    const page = await driver.readPage();
    expect(page.fields.map((f) => f.options)).toEqual([[], []]);
    expect(reopened).toHaveLength(2);
  });
});
