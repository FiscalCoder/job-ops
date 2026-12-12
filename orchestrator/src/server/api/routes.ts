/**
 * API routes for the orchestrator.
 */

import { Router } from "express";
import { aiSpendRouter } from "./routes/ai-spend";
import { appStatusRouter } from "./routes/app-status";
import { authRouter } from "./routes/auth";
import { authSsoRouter } from "./routes/auth-sso";
import { automationRouter } from "./routes/automation";
import { backupRouter } from "./routes/backup";
import { billingRouter } from "./routes/billing";
import { claudeMessagesRouter } from "./routes/claude-messages";
import { databaseRouter } from "./routes/database";
import { demoRouter } from "./routes/demo";
import { designResumeRouter } from "./routes/design-resume";
import { extractorHealthRouter } from "./routes/extractor-health";
import { ghostwriterRouter } from "./routes/ghostwriter";
import { jobsRouter } from "./routes/jobs";
import { llmAuthRouter } from "./routes/llm-auth";
import { manualJobsRouter } from "./routes/manual-jobs";
import { onboardingRouter } from "./routes/onboarding";
import { pipelineRouter } from "./routes/pipeline";
import { postApplicationProvidersRouter } from "./routes/post-application-providers";
import { postApplicationReviewRouter } from "./routes/post-application-review";
import { profileRouter } from "./routes/profile";
import { settingsRouter } from "./routes/settings";
import { tracerLinksRouter } from "./routes/tracer-links";
import { verificationMailRouter } from "./routes/verification-mail";
import { visaSponsorsRouter } from "./routes/visa-sponsors";
import { watchlistRouter } from "./routes/watchlist";
import { webhookRouter } from "./routes/webhook";
import { workdayRouter } from "./routes/workday";
import { workspacesRouter } from "./routes/workspaces";

export const apiRouter = Router();

apiRouter.use("/app", appStatusRouter);
apiRouter.use("/ai-spend", aiSpendRouter);
apiRouter.use("/billing", billingRouter);
apiRouter.use("/jobs", jobsRouter);
apiRouter.use("/jobs/:id/chat", ghostwriterRouter);
apiRouter.use("/demo", demoRouter);
apiRouter.use("/settings", settingsRouter);
apiRouter.use("/llm-auth", llmAuthRouter);
apiRouter.use("/automation", automationRouter);
apiRouter.use("/llm/claude-messages", claudeMessagesRouter);
apiRouter.use("/pipeline", pipelineRouter);
apiRouter.use("/post-application", postApplicationProvidersRouter);
apiRouter.use("/post-application", postApplicationReviewRouter);
apiRouter.use("/manual-jobs", manualJobsRouter);
apiRouter.use("/webhook", webhookRouter);
apiRouter.use("/profile", profileRouter);
apiRouter.use("/database", databaseRouter);
apiRouter.use("/design-resume", designResumeRouter);
apiRouter.use("/verification-mail", verificationMailRouter);
apiRouter.use("/visa-sponsors", visaSponsorsRouter);
apiRouter.use("/onboarding", onboardingRouter);
apiRouter.use("/backups", backupRouter);
apiRouter.use("/tracer-links", tracerLinksRouter);
apiRouter.use("/workspaces", workspacesRouter);
apiRouter.use("/auth/sso", authSsoRouter);
apiRouter.use("/auth", authRouter);
apiRouter.use("/workday", workdayRouter);
apiRouter.use("/watchlist", watchlistRouter);
apiRouter.use("/", extractorHealthRouter);
