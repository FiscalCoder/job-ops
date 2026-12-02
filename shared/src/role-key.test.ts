import { describe, expect, it } from "vitest";
import { companyRoleKey, roleKey } from "./role-key";

describe("roleKey", () => {
  it("drops a trailing place or work-mode clause", () => {
    expect(roleKey("Software Engineer - Remote")).toBe(
      roleKey("Software Engineer"),
    );
    expect(roleKey("SDE 2, Bengaluru", "Bengaluru, Karnataka")).toBe(
      roleKey("SDE 2"),
    );
    expect(roleKey("Backend Engineer | India")).toBe(
      roleKey("Backend Engineer"),
    );
    expect(roleKey("Full Stack Developer @ Pune", "Pune")).toBe(
      roleKey("Full Stack Developer"),
    );
  });

  it("keeps team, stack and short country-code clauses apart", () => {
    expect(roleKey("Senior Engineer - Backend")).not.toBe(
      roleKey("Senior Engineer - Frontend"),
    );
    expect(roleKey("Senior Engineer - QA")).not.toBe(
      roleKey("Senior Engineer"),
    );
    expect(roleKey("Senior Engineer - AI")).not.toBe(
      roleKey("Senior Engineer"),
    );
    // A city the job isn't in is a different role, not a decoration.
    expect(roleKey("SDE 2, Mumbai", "Bengaluru")).not.toBe(roleKey("SDE 2"));
  });

  it("keeps a title of fewer than two words whole, and unwraps brackets", () => {
    expect(roleKey("Engineer - Remote")).toBe("engineer remote");
    expect(roleKey("Software Engineer (Backend)")).toBe(
      roleKey("Software Engineer Backend"),
    );
    expect(roleKey("")).toBe("");
  });

  it("pairs company and role", () => {
    expect(
      companyRoleKey({
        employer: "Acme Inc.",
        title: "Software Engineer - Remote",
      }),
    ).toBe(companyRoleKey({ employer: "acme", title: "Software Engineer" }));
  });
});
