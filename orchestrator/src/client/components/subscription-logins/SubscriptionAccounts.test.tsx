import * as authApi from "@client/api/llm-auth";
import { renderWithQueryClient } from "@client/test/renderWithQueryClient";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SubscriptionAccounts } from "./SubscriptionAccounts";

vi.mock("@client/api/llm-auth", () => ({
  getSubscriptionAccounts: vi.fn(),
  saveSubscriptionAccounts: vi.fn(),
  addSubscriptionAccount: vi.fn(),
  getLlmAuthStatus: vi.fn(),
}));

const view: authApi.SubscriptionAccountsView = {
  saved: true,
  accounts: [
    {
      id: "claude",
      provider: "claude_cli",
      label: "Main Claude",
      fiveHourCap: 100,
      weeklyCap: 100,
    },
    {
      id: "acc-aaaaaaaa",
      provider: "claude_cli",
      label: "Claude 2",
      fiveHourCap: 90,
      weeklyCap: 90,
    },
  ],
  connections: {
    claude: { connected: true, state: "ok" },
    "acc-aaaaaaaa": { connected: false, state: "missing" },
  },
};

describe("SubscriptionAccounts", () => {
  beforeEach(() => {
    vi.mocked(authApi.getSubscriptionAccounts).mockResolvedValue(view);
    vi.mocked(authApi.saveSubscriptionAccounts).mockImplementation(
      async (accounts) => ({
        ...view,
        accounts,
      }),
    );
  });

  it("saves a new order and limits only when asked", async () => {
    renderWithQueryClient(<SubscriptionAccounts />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Move Claude 2 up" }),
    );
    fireEvent.change(screen.getAllByLabelText("Week")[1] as HTMLElement, {
      target: { value: "60" },
    });
    expect(authApi.saveSubscriptionAccounts).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "Save order and limits" }),
    );
    await waitFor(() =>
      expect(authApi.saveSubscriptionAccounts).toHaveBeenCalledWith([
        view.accounts[1],
        { ...view.accounts[0], weeklyCap: 60 },
      ]),
    );
    expect(
      await screen.findByRole("button", { name: "Add Claude account" }),
    ).toBeInTheDocument();
  });
});
