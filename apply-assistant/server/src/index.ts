import { mkdirSync } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { loadConfig } from "./config.js";
import { createApp } from "./http/app.js";
import { JobOpsClient } from "./jobops/client.js";
import { openStore } from "./store/db.js";
import { createAiCallStore } from "./store/ai-call-store.js";
import { createAppliedCleanup } from "./store/applied-cleanup.js";
import { backUpOnceADay } from "./store/backup.js";
import { createRunsRepo } from "./store/runs-repo.js";
import { loadAccountKey } from "./store/site-accounts-repo.js";
import { createTraceStore } from "./store/trace-store.js";
import { createUserSettingsRepo } from "./store/user-settings-repo.js";
import { backfillRunCosts, createSpendService } from "./usage/spend-service.js";

const config = loadConfig(process.env);
mkdirSync(config.dataDir, { recursive: true });
const db = openStore(path.join(config.dataDir, "apply.db"));
const log = (line: string) => console.log(line);
const trace = createTraceStore({
  db,
  dir: path.join(config.dataDir, "traces"),
  log,
});
const aiCalls = createAiCallStore({
  db,
  dir: path.join(config.dataDir, "ai-calls"),
  log,
});
const PRUNE_EVERY_MS = 6 * 60 * 60 * 1000;
const prune = () => {
  try {
    const dropped = trace.prune();
    if (dropped.events || dropped.snapshots)
      log(
        `[trace] pruned ${dropped.events} events, ${dropped.snapshots} snapshots`,
      );
  } catch (error) {
    log(`[trace] prune failed: ${String(error)}`);
  }
  try {
    const dropped = aiCalls.prune();
    if (dropped.payloads || dropped.rows)
      log(
        `[ai-calls] pruned ${dropped.payloads} payloads, ${dropped.rows} rows`,
      );
  } catch (error) {
    log(`[ai-calls] prune failed: ${String(error)}`);
  }
  try {
    const name = backUpOnceADay(db, config.dataDir);
    if (name) log(`[backup] made ${name}`);
  } catch (error) {
    log(`[backup] failed: ${String(error)}`);
  }
};
prune();
// Idempotent: jobs this server already knows are applied lose their snapshots.
try {
  const jobs = createAppliedCleanup({ db, trace, aiCalls, log }).backfill();
  if (jobs) log(`[cleanup] deleted snapshots of ${jobs} applied job(s)`);
} catch (error) {
  log(`[cleanup] applied backfill failed: ${String(error)}`);
}
// One-off, idempotent: store Claude's cost for finished runs that never had it.
try {
  const runsRepo = createRunsRepo(db);
  const filled = backfillRunCosts(
    db,
    createSpendService({
      runs: runsRepo,
      trace,
      settings: createUserSettingsRepo(db),
    }),
    runsRepo,
  );
  if (filled) log(`[usage] stored Claude's cost for ${filled} finished run(s)`);
} catch (error) {
  log(`[usage] cost backfill failed: ${String(error)}`);
}
setInterval(prune, PRUNE_EVERY_MS).unref();
const jobOps = new JobOpsClient(config.jobOpsBaseUrl);
const app = createApp({
  jobOps,
  db,
  authCacheSeconds: config.authCacheSeconds,
  accountKey: loadAccountKey(path.join(config.dataDir, ".account-key")),
  phoneScript: path.resolve(config.dataDir, "phone.user.js"),
  claude: {
    messages: config.claude.apiKey
      ? new Anthropic({ apiKey: config.claude.apiKey }).messages
      : null,
    messagesFor: (apiKey) => new Anthropic({ apiKey }).messages,
    subscription: (token, body) => jobOps.claudeMessages(token, body),
    dailyTokenLimit: config.claude.dailyTokenLimit,
    mapModel: config.claude.mapModel,
    draftModel: config.claude.draftModel,
  },
  log,
  trace,
  aiCalls,
});

const server = app.listen(config.port, () => {
  console.log(
    `[apply-assistant] listening on :${config.port}, Job Ops at ${config.jobOpsBaseUrl}, Claude ${config.claude.mapModel} / ${config.claude.draftModel}, server key ${config.claude.apiKey ? "set (the admin's)" : "not set"}`,
  );
});

const shutdown = () => {
  server.close(() => {
    db.close();
    process.exit(0);
  });
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
