import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import express from "express";
import { z } from "zod";
import { createClaudeAnswerer, type MessagesApi } from "../claude/answerer.js";
import type {
  JobOpsApi,
  SubscriptionCallBody,
  SubscriptionReply,
} from "../jobops/client.js";
import { createPlans } from "../plan/plans-service.js";
import { createAnswerBankRepo } from "../store/answer-bank-repo.js";
import { createAttemptsRepo } from "../store/attempts-repo.js";
import { createSiteAccountsRepo } from "../store/site-accounts-repo.js";
import { createSiteLoginsRepo } from "../store/site-logins-repo.js";
import { createApplyTargetsRepo } from "../store/apply-targets-repo.js";
import { createAtsBoardsRepo } from "../store/ats-boards-repo.js";
import { createCapturedLinksRepo } from "../store/captured-links-repo.js";
import { createSettled } from "../plan/settled.js";
import { createClaudeAnswersRepo } from "../store/claude-answers-repo.js";
import { createFillPlansRepo } from "../store/fill-plans-repo.js";
import { createFormSchemasRepo } from "../store/form-schemas-repo.js";
import { createBlockedSkipsRepo } from "../store/blocked-skips-repo.js";
import { createCompanyLimitsRepo } from "../store/company-limits-repo.js";
import { createSiteRecipesRepo } from "../store/site-recipes-repo.js";
import { createNavigator } from "../claude/navigate.js";
import { createPageMapper } from "../claude/page-map.js";
import { createPageMapsRepo } from "../store/page-maps-repo.js";
import { createOperator } from "../claude/operate.js";
import { savedAnswersForPrompt } from "../claude/questions.js";
import { createNavigateRoutes } from "./navigate-routes.js";
import { createOperateRoutes } from "./operate-routes.js";
import { createLearnedAnswersRepo } from "../store/learned-answers-repo.js";
import { createClaudeAccess } from "../claude/access.js";
import { aiJobContext } from "../claude/ai-context.js";
import { dailyTokenCap, jobTokenCap } from "../claude/daily-cap.js";
import { scaledDailyLimit } from "../claude/daily-limit.js";
import { loggedMessages } from "../claude/logged-messages.js";
import { subscriptionFirst, withoutClaude } from "../claude/subscription.js";
import { type AiCallStore, createAiCallStore } from "../store/ai-call-store.js";
import { createAppliedCleanup } from "../store/applied-cleanup.js";
import { createChoicePicksRepo } from "../store/choice-picks-repo.js";
import { claimUnowned, currentUser } from "../store/owner.js";
import { createUserSettingsRepo } from "../store/user-settings-repo.js";
import { createRunsRepo } from "../store/runs-repo.js";
import { createTraceStore, type TraceStore } from "../store/trace-store.js";
import { createAnswerBankRoutes } from "./answer-bank-routes.js";
import { createAuthMiddleware, sendJobOpsFailure } from "./auth.js";
import { createCaptureRoutes } from "./capture-routes.js";
import { sendError, sendOk } from "./envelope.js";
import { createKitRoutes } from "./kit-routes.js";
import { createBlocklistRoutes } from "./blocklist-routes.js";
import { createCompanyRoutes } from "./company-routes.js";
import { createImportRoutes } from "./import-routes.js";
import { createSettingsRoutes } from "./settings-routes.js";
import { createSiteRoutes } from "./site-routes.js";
import { createLearnedRoutes } from "./learned-routes.js";
import { createLookupRoutes } from "./lookup-routes.js";
import { createJobOwnership } from "./ownership.js";
import { createPlanRoutes } from "./plan-routes.js";
import { createProgressRoutes } from "./progress-routes.js";
import { createRunRoutes } from "./run-routes.js";
import {
  createApiLimiter,
  createLoginLimiter,
  securityHeaders,
} from "./security.js";
import { createTraceRoutes } from "./trace-routes.js";
import { createUnattendedRoutes } from "./unattended-routes.js";
import { createUsageRoutes } from "./usage-routes.js";
import { createSpendService } from "../usage/spend-service.js";

/** The web page (answer bank + queue), served from the same origin as the API. */
const PUBLIC_DIR = fileURLToPath(new URL("../../public", import.meta.url));

export interface AppDeps {
  readonly jobOps: JobOpsApi;
  readonly db: DatabaseSync;
  readonly authCacheSeconds: number;
  /** Seals the passwords of accounts made on application sites; tests leave it out. */
  readonly accountKey?: Buffer;
  /** The phone's script (extension/src/phone/), put there by the auto-apply deploy. */
  readonly phoneScript?: string;
  /**
   * Claude for unrecognised questions: each user's own key, or for Job Ops' admin the server's
   * (`messages`, null without one). Absent: no Claude at all.
   */
  readonly claude?: {
    readonly messages: MessagesApi | null;
    /** Claude's API with a user's own key (tests leave it out: their keys then aren't used). */
    readonly messagesFor?: (apiKey: string) => MessagesApi;
    /** One call on the user's own Claude subscription via Job Ops; tried before any API key. */
    readonly subscription?: (
      token: string,
      body: SubscriptionCallBody,
    ) => Promise<SubscriptionReply>;
    /** Tokens a user may spend a day (UTC) across both routes; 0 or absent: no cap. */
    readonly dailyTokenLimit?: number;
    readonly mapModel: string;
    readonly draftModel: string;
  } | null;
  readonly log?: (line: string) => void;
  /** The run trace; tests leave it out and share one in the temp folder (made on first snapshot). */
  readonly trace?: TraceStore;
  /** Every Claude call end to end; tests leave it out and share one in the temp folder. */
  readonly aiCalls?: AiCallStore;
}

const loginBody = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});
/** The day's Claude cap: scaled with the user's Claude plans when calls go through Job Ops. */
function dailyLimitOf(
  base: number,
  subscription: unknown,
  jobOps: JobOpsApi,
): number | (() => Promise<number>) {
  const readRoom = jobOps.claudePace?.bind(jobOps);
  return base > 0 && subscription && readRoom ? scaledDailyLimit(base, readRoom) : base;
}

export function createApp({
  jobOps,
  db,
  authCacheSeconds,
  accountKey = randomBytes(32),
  phoneScript,
  claude,
  log,
  trace = createTraceStore({
    db,
    dir: path.join(tmpdir(), "apply-assistant-test-trace"),
  }),
  aiCalls = createAiCallStore({
    db,
    dir: path.join(tmpdir(), "apply-assistant-test-ai-calls"),
  }),
}: AppDeps) {
  const app = express();
  const record = trace.record;
  const answers = createAnswerBankRepo(db);
  const cleanup = createAppliedCleanup({
    db,
    trace,
    aiCalls,
    jobOps,
    ...(log ? { log } : {}),
  });
  // Data from before apply-assistant had users was all one person's: Job Ops' admin.
  let claimed = false;
  const requireUser = createAuthMiddleware(jobOps, authCacheSeconds, (user, token) => {
    // Jobs Job Ops has as applied (however that happened) lose their snapshots; throttled.
    void cleanup.sweep(user.id, token);
    if (claimed || !user.isSystemAdmin) return;
    claimed = true;
    const rows = claimUnowned(db, user.id);
    if (rows)
      log?.(`[users] ${rows} rows from before users given to ${user.username}`);
  });
  const onApplied = (jobId: string) => {
    cleanup.onApplied(currentUser(), jobId);
  };

  app.disable("x-powered-by");
  // One hop: nginx (CloudPanel) is the only way in, so its X-Forwarded-For is the client.
  app.set("trust proxy", 1);
  app.use(securityHeaders);
  // Cloudflare in front keeps a .js for four hours unless told not to: an update came hours late.
  const fresh = { "cache-control": "private, no-cache" };
  app.use(express.static(PUBLIC_DIR, { index: "index.html", setHeaders: (res) => void res.set(fresh) }));
  // Without a login: Violentmonkey installs and updates it from here, and it holds no secrets.
  if (phoneScript)
    app.get("/phone.user.js", (_req, res, next) => {
      res.sendFile(phoneScript, { cacheControl: false, headers: fresh }, (error) => {
        if (error && !res.headersSent) next();
      });
    });
  app.use(createApiLimiter());
  // Lookup results can carry several job descriptions.
  app.use(express.json({ limit: "5mb" }));

  app.get("/health", (_req, res) => sendOk(res, { status: "ok" }));

  app.post("/auth/login", createLoginLimiter(), async (req, res) => {
    const body = loginBody.safeParse(req.body);
    if (!body.success)
      return sendError(
        res,
        400,
        "INVALID_REQUEST",
        "Username and password are required",
      );
    try {
      return sendOk(
        res,
        await jobOps.login(body.data.username, body.data.password),
      );
    } catch (error) {
      return sendJobOpsFailure(res, error);
    }
  });

  const targets = createApplyTargetsRepo(db);
  const schemas = createFormSchemasRepo(db);
  const planStore = createFillPlansRepo(db);
  const userSettings = createUserSettingsRepo(db);
  const access = claude
    ? createClaudeAccess({
        settings: userSettings,
        serverMessages: claude.messages,
        messagesFor:
          claude.messagesFor ??
          (() => {
            throw new Error("Users' own Claude keys aren't set up here");
          }),
      })
    : null;
  // Every call is logged end to end: subscription first, else the user's (or the server's) key,
  // both under one daily token cap.
  const routed =
    access && claude?.subscription
      ? subscriptionFirst({
          call: claude.subscription,
          fallback: access.messages,
          ...(log ? { log } : {}),
        })
      : access?.messages;
  const messages = routed
    ? loggedMessages(
        jobTokenCap(
          dailyTokenCap(
            routed,
            aiCalls.tokensUsedSince,
            dailyLimitOf(claude?.dailyTokenLimit ?? 0, claude?.subscription, jobOps),
            undefined,
            claude?.subscription ? withoutClaude(claude.subscription) : null,
            aiCalls.jobTokensUsedSince,
          ),
          aiCalls.jobTokensUsedSince,
        ),
        aiCalls,
      )
    : null;
  const answerer =
    claude && access && messages
      ? createClaudeAnswerer({
          messages,
          unavailable: access.unavailable,
          mapModel: claude.mapModel,
          draftModel: claude.draftModel,
          cache: createClaudeAnswersRepo(db),
          ...(log ? { log } : {}),
        })
      : null;
  const operator =
    claude && messages
      ? createOperator({ messages, model: claude.draftModel })
      : null;
  const navigator =
    claude && messages
      ? createNavigator({ messages, model: claude.draftModel })
      : null;
  const pageMapper =
    claude && messages
      ? createPageMapper({
          messages,
          model: claude.mapModel,
          deepModel: claude.draftModel,
          store: createPageMapsRepo(db),
        })
      : null;
  const learned = createLearnedAnswersRepo(db);
  const limits = createCompanyLimitsRepo(db);
  const plans = createPlans({
    pageMapper,
    jobOps,
    targets,
    schemas,
    plans: planStore,
    answers,
    answerer,
    ...(log ? { log } : {}),
    trace: record,
    learned,
    choicePicks: createChoicePicksRepo(db),
    settled: createSettled(createClaudeAnswersRepo(db)),
  });

  // Per-job data (plan, posting, kit, trace) only for your own jobs.
  const ownership = createJobOwnership(jobOps);
  app.use(
    ["/plans/:jobId", "/kit/:jobId", "/jobs/:jobId", "/trace/jobs/:jobId"],
    requireUser,
    ownership.guard,
    // Claude calls made for the request are logged against this job, run and field.
    aiJobContext,
  );
  app.use(requireUser, createAnswerBankRoutes(answers));
  app.use(
    requireUser,
    createSettingsRoutes({ settings: userSettings, access }),
  );
  app.use(requireUser, createCompanyRoutes(limits));
  app.use(
    requireUser,
    createBlocklistRoutes({ jobOps, skips: createBlockedSkipsRepo(db) }),
  );
  app.use(requireUser, createImportRoutes({ jobOps, trace: record }));
  app.use(requireUser, createPlanRoutes(plans));
  app.use(
    requireUser,
    createSiteRoutes({
      plans,
      recipes: createSiteRecipesRepo(db),
      trace: record,
    }),
  );
  app.use(
    requireUser,
    createOperateRoutes({
      operator,
      answerer,
      trace: record,
      savedAnswers: () =>
        savedAnswersForPrompt(
          new Map(answers.list().map((a) => [a.key, a.value])),
        ),
    }),
  );
  app.use(
    requireUser,
    createNavigateRoutes({ navigator, answerer, jobOps, targets, trace: record }),
  );
  app.use(
    requireUser,
    createUnattendedRoutes({
      jobOps,
      accounts: createSiteAccountsRepo(db, accountKey),
      logins: createSiteLoginsRepo(db, accountKey),
      you: () => {
        const saved = (key: string) => answers.get(key)?.value ?? null;
        return { country: saved("location.current_country"), firstName: saved("identity.first_name"), lastName: saved("identity.last_name") };
      },
      attempts: createAttemptsRepo(db),
      trace: record,
    }),
  );
  const runs = createRunsRepo(db);
  const spend = createSpendService({ runs, trace, settings: userSettings });
  app.use(
    requireUser,
    createRunRoutes({
      jobOps,
      runs,
      answers,
      trace: record,
      onRunEnded: (run) => spend.recordRunCost(run),
      onApplied,
    }),
  );
  app.use(requireUser, createUsageRoutes({ runs, spend, jobOps }));
  app.use(requireUser, createTraceRoutes({ jobOps, runs, trace }));
  app.use(requireUser, createProgressRoutes({ jobOps, runs, trace }));
  app.use(
    requireUser,
    createLearnedRoutes({
      jobOps,
      learned,
      plans,
      trace: record,
      ...(log ? { log } : {}),
    }),
  );
  app.use(
    requireUser,
    createKitRoutes({
      jobOps,
      targets,
      answers,
      planStore,
      answerer,
      trace: record,
      onApplied,
    }),
  );
  app.use(
    requireUser,
    createLookupRoutes({
      jobOps,
      targets,
      boards: createAtsBoardsRepo(db),
      schemas,
      plans,
      planStore,
      limits,
      trace: record,
      ownership,
    }),
  );

  app.use(
    requireUser,
    createCaptureRoutes({
      jobOps,
      targets,
      links: createCapturedLinksRepo(db),
      trace: record,
    }),
  );

  app.use((_req, res) => sendError(res, 404, "NOT_FOUND", "Not found"));

  return app;
}
