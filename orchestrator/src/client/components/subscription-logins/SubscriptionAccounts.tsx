import type { SubscriptionAccount } from "@client/api/llm-auth";
import * as authApi from "@client/api/llm-auth";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  editAccount,
  isMainAccountId,
  moveAccount,
  nextLabel,
  PROVIDER_NAMES,
  parseCap,
  removeAccount,
} from "./account-order";
import { ClaudeSubscriptionCard } from "./ClaudeSubscriptionCard";
import { CodexSubscriptionCard } from "./CodexSubscriptionCard";
import { FeedbackText, SubscriptionStateBadge } from "./SubscriptionStateBadge";
import { getErrorMessage } from "./status-helpers";
import { useSubscriptionAuth } from "./useSubscriptionAuth";

export const SUBSCRIPTION_ACCOUNTS_QUERY_KEY = [
  "llm-auth",
  "accounts",
] as const;

interface SubscriptionAccountsProps {
  disabled?: boolean;
}

/** Sign-in for one extra account, with the same cards as the main logins. */
function AccountSignIn({
  account,
  disabled,
}: {
  account: SubscriptionAccount;
  disabled: boolean;
}) {
  const queryClient = useQueryClient();
  const controller = useSubscriptionAuth({ account: account.id });
  const status = controller.status;
  const connected =
    account.provider === "claude_cli"
      ? status?.claude.connected
      : status?.codex.connected;
  useEffect(() => {
    if (connected === undefined) return;
    void queryClient.invalidateQueries({
      queryKey: SUBSCRIPTION_ACCOUNTS_QUERY_KEY,
    });
  }, [connected, queryClient]);

  if (!status)
    return <FeedbackText tone="error" message={controller.loadError} />;
  return account.provider === "claude_cli" ? (
    <ClaudeSubscriptionCard
      claude={status.claude}
      controller={controller}
      disabled={disabled}
    />
  ) : (
    <CodexSubscriptionCard
      codex={status.codex}
      controller={controller}
      disabled={disabled}
    />
  );
}

function CapInput({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  disabled: boolean;
  onChange: (cap: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const id = useId();
  useEffect(() => setText(String(value)), [value]);
  return (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      <label htmlFor={id}>{label}</label>
      <Input
        id={id}
        className="h-7 w-16 text-xs"
        inputMode="numeric"
        value={text}
        disabled={disabled}
        onChange={(event) => {
          setText(event.target.value);
          const cap = parseCap(event.target.value);
          if (cap !== null) onChange(cap);
        }}
      />
      %
    </span>
  );
}

export function SubscriptionAccounts({
  disabled = false,
}: SubscriptionAccountsProps) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: SUBSCRIPTION_ACCOUNTS_QUERY_KEY,
    queryFn: () => authApi.getSubscriptionAccounts(),
    retry: false,
  });
  const [draft, setDraft] = useState<SubscriptionAccount[] | null>(null);
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const onSaved = (view: authApi.SubscriptionAccountsView) => {
    queryClient.setQueryData(SUBSCRIPTION_ACCOUNTS_QUERY_KEY, view);
    setDraft(null);
  };
  const save = useMutation({
    mutationFn: (accounts: SubscriptionAccount[]) =>
      authApi.saveSubscriptionAccounts(accounts),
    onSuccess: onSaved,
  });
  const add = useMutation({
    mutationFn: authApi.addSubscriptionAccount,
    onSuccess: (view) => {
      onSaved(view);
      setSigningIn(view.accounts.at(-1)?.id ?? null);
    },
  });

  const view = query.data;
  if (!view) {
    return (
      <FeedbackText
        tone="error"
        message={
          query.error
            ? getErrorMessage(query.error, "Could not load your accounts.")
            : null
        }
      />
    );
  }
  const accounts = draft ?? view.accounts;
  const busy = disabled || save.isPending || add.isPending;
  const error = save.error ?? add.error;

  return (
    <section
      aria-labelledby="subscription-accounts-title"
      className="space-y-3 rounded-lg border border-border/70 bg-card p-4"
    >
      <div className="space-y-1">
        <h4 id="subscription-accounts-title" className="text-sm font-semibold">
          Account order and limits
        </h4>
        <p className="text-xs text-muted-foreground">
          Every AI task, and self-heal, uses the first account that is signed in
          and under both of its limits, then the next one. Limits are a share of
          that account's own 5-hour and weekly usage.
        </p>
        {view.saved ? null : (
          <p className="text-xs text-muted-foreground">
            Not saved yet: this is how your logins are used today. Saving it
            replaces “use the other subscription” and the ChatGPT limit.
          </p>
        )}
      </div>

      <ol className="space-y-2">
        {accounts.map((account, index) => {
          const connection = view.connections[account.id];
          const extra = !isMainAccountId(account.id);
          return (
            <li
              key={account.id}
              className="space-y-2 rounded-md border border-border/60 p-2"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-5 text-xs font-semibold">{index + 1}.</span>
                <Input
                  aria-label="Account name"
                  className="h-7 w-36 text-xs"
                  value={account.label}
                  maxLength={40}
                  disabled={busy}
                  onChange={(event) =>
                    setDraft(
                      editAccount(accounts, account.id, {
                        label: event.target.value,
                      }),
                    )
                  }
                />
                <span className="text-xs text-muted-foreground">
                  {PROVIDER_NAMES[account.provider]}
                </span>
                <SubscriptionStateBadge
                  view={
                    connection?.connected
                      ? { tone: "ok", label: "Signed in" }
                      : { tone: "idle", label: "Not signed in" }
                  }
                />
                <CapInput
                  label="5-hour"
                  value={account.fiveHourCap}
                  disabled={busy}
                  onChange={(cap) =>
                    setDraft(
                      editAccount(accounts, account.id, { fiveHourCap: cap }),
                    )
                  }
                />
                <CapInput
                  label="Week"
                  value={account.weeklyCap}
                  disabled={busy}
                  onChange={(cap) =>
                    setDraft(
                      editAccount(accounts, account.id, { weeklyCap: cap }),
                    )
                  }
                />
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Move ${account.label} up`}
                  disabled={busy || index === 0}
                  onClick={() => setDraft(moveAccount(accounts, index, -1))}
                >
                  <ArrowUp className="h-3.5 w-3.5" aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Move ${account.label} down`}
                  disabled={busy || index === accounts.length - 1}
                  onClick={() => setDraft(moveAccount(accounts, index, 1))}
                >
                  <ArrowDown className="h-3.5 w-3.5" aria-hidden />
                </Button>
                {extra ? (
                  <>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        setSigningIn(
                          signingIn === account.id ? null : account.id,
                        )
                      }
                    >
                      {signingIn === account.id ? "Close" : "Sign in"}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove ${account.label}`}
                      disabled={busy || accounts.length === 1}
                      onClick={() =>
                        setDraft(removeAccount(accounts, account.id))
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    </Button>
                  </>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    signed in above
                  </span>
                )}
              </div>
              {extra &&
              signingIn === account.id &&
              view.accounts.some((a) => a.id === account.id) ? (
                <AccountSignIn account={account} disabled={busy} />
              ) : null}
            </li>
          );
        })}
      </ol>

      <div className="flex flex-wrap items-center gap-2">
        {draft ? (
          <>
            <Button
              type="button"
              size="sm"
              disabled={busy || draft.some((a) => !a.label.trim())}
              onClick={() => save.mutate(draft)}
            >
              {save.isPending ? "Saving..." : "Save order and limits"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setDraft(null)}
            >
              Discard changes
            </Button>
          </>
        ) : (
          (["claude_cli", "codex"] as const).map((provider) => (
            <Button
              key={provider}
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                add.mutate({ provider, label: nextLabel(accounts, provider) })
              }
            >
              Add {PROVIDER_NAMES[provider]} account
            </Button>
          ))
        )}
      </div>
      {draft ? (
        <p className="text-xs text-muted-foreground">
          Removing an extra account signs it out. Save or discard before adding
          another.
        </p>
      ) : null}
      <FeedbackText
        tone="error"
        message={
          error ? getErrorMessage(error, "Could not save your accounts.") : null
        }
      />
    </section>
  );
}
