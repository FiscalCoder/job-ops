import type { SubscriptionAccount } from "@client/api/llm-auth";
import { describe, expect, it } from "vitest";
import {
  editAccount,
  moveAccount,
  nextLabel,
  parseCap,
  removeAccount,
} from "./account-order";

const list: SubscriptionAccount[] = [
  {
    id: "claude",
    provider: "claude_cli",
    label: "Main Claude",
    fiveHourCap: 100,
    weeklyCap: 100,
  },
  {
    id: "codex",
    provider: "codex",
    label: "Main ChatGPT",
    fiveHourCap: 50,
    weeklyCap: 50,
  },
  {
    id: "acc-aaaaaaaa",
    provider: "claude_cli",
    label: "Claude 2",
    fiveHourCap: 90,
    weeklyCap: 90,
  },
];

describe("account list edits", () => {
  it("moves an account up or down, never past the ends, without changing the original", () => {
    expect(moveAccount(list, 2, -1).map((a) => a.id)).toEqual([
      "claude",
      "acc-aaaaaaaa",
      "codex",
    ]);
    expect(moveAccount(list, 0, -1).map((a) => a.id)).toEqual([
      "claude",
      "codex",
      "acc-aaaaaaaa",
    ]);
    expect(list[1]?.id).toBe("codex");
  });

  it("edits and removes by id", () => {
    expect(editAccount(list, "codex", { weeklyCap: 70 })[1]?.weeklyCap).toBe(
      70,
    );
    expect(removeAccount(list, "codex").map((a) => a.id)).toEqual([
      "claude",
      "acc-aaaaaaaa",
    ]);
  });

  it("accepts whole percents from 1 to 100", () => {
    expect(["0", "101", "5.5", "", "x"].map(parseCap)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
    expect(parseCap("75")).toBe(75);
  });

  it("names a new account after the next free number", () => {
    expect(nextLabel(list, "claude_cli")).toBe("Claude 3");
    expect(nextLabel(list, "codex")).toBe("ChatGPT 2");
  });
});
