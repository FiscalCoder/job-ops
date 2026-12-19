import { badRequest, notFound, serviceUnavailable } from "@infra/errors";
import { asyncRoute, fail, ok } from "@infra/http";
import { logger } from "@infra/logger";
import { isDemoMode, sendDemoBlocked } from "@server/config/demo";
import * as settingsRepo from "@server/repositories/settings";
import { resetCodexSession } from "@server/services/llm/codex/client";
import { disconnectCodexAuth } from "@server/services/llm/codex/login";
import {
  accountScope,
  accountsSchema,
  defaultAccounts,
  isAccountId,
  isMainAccount,
  MAX_ACCOUNTS,
  newAccountId,
  readAccounts,
  removeAccountLogin,
  type SubscriptionAccount,
  writeAccounts,
} from "@server/services/llm/subscription-auth/accounts";
import {
  type CliAuthScope,
  getCliAuthScope,
  runOnAccount,
} from "@server/services/llm/subscription-auth/scope";
import {
  readClaudeConnection,
  readCodexConnection,
} from "@server/services/llm/subscription-auth/status";
import { clearUsageExhausted } from "@server/services/llm/subscription-auth/usage-backoff";
import { settingsRegistry } from "@shared/settings-registry";
import type { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";

/**
 * Fork: the caller's subscription accounts, in the order calls use them, with
 * a 5-hour and a weekly cap each. `?account=<id>` on the login routes signs in
 * or out one of the caller's extra accounts instead of their main login.
 */
const NEW_ACCOUNT_CAP = 90;

const addBodySchema = z.object({
  provider: z.enum(["claude_cli", "codex"]),
  label: z.string().trim().min(1).max(40),
});
const saveBodySchema = z.object({ accounts: accountsSchema });

async function savedOrDefault(
  base: CliAuthScope,
): Promise<{ saved: boolean; accounts: SubscriptionAccount[] }> {
  const saved = await readAccounts(base);
  if (saved) return { saved: true, accounts: saved };
  const primary = await settingsRepo.getSetting("llmProvider");
  const { parse, default: fallback } = settingsRegistry.chatgptUsageCap;
  const cap =
    parse((await settingsRepo.getSetting("chatgptUsageCap")) ?? undefined) ??
    fallback();
  return { saved: false, accounts: defaultAccounts(primary, cap) };
}

async function accountsView(base: CliAuthScope) {
  const { saved, accounts } = await savedOrDefault(base);
  const connections = await Promise.all(
    accounts.map(async (account) => {
      const scope = accountScope(base, account.id);
      const connection =
        account.provider === "claude_cli"
          ? await readClaudeConnection(scope)
          : await readCodexConnection(scope);
      return [
        account.id,
        { connected: connection.connected, state: connection.state },
      ] as const;
    }),
  );
  return { saved, accounts, connections: Object.fromEntries(connections) };
}

/** Extra accounts left out of the new list are signed out for good. */
async function forgetDropped(
  base: CliAuthScope,
  before: readonly SubscriptionAccount[],
  after: readonly SubscriptionAccount[],
): Promise<void> {
  const kept = new Set(after.map((a) => a.id));
  for (const account of before) {
    if (kept.has(account.id) || isMainAccount(account.id)) continue;
    const scope = accountScope(base, account.id);
    if (account.provider === "codex") {
      await disconnectCodexAuth(scope).catch(() => undefined);
      await resetCodexSession(scope).catch(() => undefined);
    }
    await removeAccountLogin(base, account.id);
  }
}

function blockInDemo(res: Response): boolean {
  if (!isDemoMode()) return false;
  sendDemoBlocked(res, "Subscription logins are disabled in the public demo.", {
    route: "llm-auth/accounts",
  });
  return true;
}

/** Login routes act on the extra account named in `?account=` (the caller's own). */
export function accountScopeMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const id = req.query.account;
  const ignored =
    req.path.startsWith("/accounts") || req.path === "/claude/pace";
  if (id === undefined || ignored) {
    next();
    return;
  }
  if (typeof id !== "string" || !isAccountId(id)) {
    fail(res, badRequest("Unknown subscription account."));
    return;
  }
  if (isMainAccount(id)) {
    next();
    return;
  }
  const base = getCliAuthScope();
  readAccounts(base)
    .then((accounts) => {
      if (!accounts?.some((a) => a.id === id)) {
        fail(res, notFound("That subscription account isn't in your list."));
        return;
      }
      runOnAccount({ scope: accountScope(base, id) }, () => next());
    })
    .catch(next);
}

export function registerAccountRoutes(router: Router): void {
  router.get(
    "/accounts",
    asyncRoute(async (_req: Request, res: Response) => {
      ok(res, await accountsView(getCliAuthScope()));
    }),
  );

  router.post(
    "/accounts",
    asyncRoute(async (req: Request, res: Response) => {
      if (blockInDemo(res)) return;
      const body = addBodySchema.safeParse(req.body);
      if (!body.success) {
        fail(
          res,
          badRequest("Give the account a name and pick Claude or ChatGPT."),
        );
        return;
      }
      const base = getCliAuthScope();
      const { accounts } = await savedOrDefault(base);
      if (accounts.length >= MAX_ACCOUNTS) {
        fail(res, badRequest(`At most ${MAX_ACCOUNTS} accounts.`));
        return;
      }
      await writeAccounts(base, [
        ...accounts,
        {
          id: newAccountId(),
          provider: body.data.provider,
          label: body.data.label,
          fiveHourCap: NEW_ACCOUNT_CAP,
          weeklyCap: NEW_ACCOUNT_CAP,
        },
      ]);
      ok(res, await accountsView(base));
    }),
  );

  router.put(
    "/accounts",
    asyncRoute(async (req: Request, res: Response) => {
      if (blockInDemo(res)) return;
      const body = saveBodySchema.safeParse(req.body);
      if (!body.success) {
        fail(
          res,
          badRequest(
            body.error.issues[0]?.message ?? "That account list isn't valid.",
          ),
        );
        return;
      }
      const base = getCliAuthScope();
      const { accounts: before } = await savedOrDefault(base);
      // New extra accounts come from POST only, so their folders are always made here.
      const known = new Set(before.map((a) => a.id));
      const unknown = body.data.accounts.find(
        (a) => !isMainAccount(a.id) && !known.has(a.id),
      );
      if (unknown) {
        fail(res, badRequest("Add new accounts with “Add account” first."));
        return;
      }
      try {
        const saved = await writeAccounts(base, body.data.accounts);
        await forgetDropped(base, before, saved);
        clearUsageExhausted(base.scopeKey);
        ok(res, await accountsView(base));
      } catch (error) {
        logger.warn("Saving subscription accounts failed", {
          message: error instanceof Error ? error.message : String(error),
        });
        fail(
          res,
          serviceUnavailable("Could not save your accounts right now."),
        );
      }
    }),
  );
}
