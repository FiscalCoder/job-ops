# Job Ops pipeline

As of 2026-12-19. The owner's account is tenant `tenant_default`; other tenants have their own settings and prompts.

## Sources and the daily search

- Saved search "Remote+onsite v1" (per tenant), run at `DAILY_SEARCH_HOURS` (21 and 03 UTC). Sources: startupjobs, indeed, arbeitnow, remotive, hackernews, freehire. LinkedIn and Naukri were taken out on 2026-12-13 (auto-apply can't use them anyway); LinkedIn searches are for the admin only.
- 10 search terms (the maximum), 5 cities plus remote worldwide, budget 375 (about 9 per term). Indeed and Naukri get an extra "Remote" search per term.
- `JOB_DISCOVERY_MAX_AGE_HOURS=24`: each run keeps the last day's listings.
- **freehire**: its free API hides employer links (`url: ""`); the only link is a redirect (`apply_url`) followed in the browser. Many of its jobs end on LinkedIn or other boards (held by auto-apply as "leads to LinkedIn or a job board"). Its `source_type`/`source` are kept in `listingType` ("aggregator:linkedin", "ats:workday"; 2027-01-02): freehire links marked aggregator or social count as a job board's for tailoring (`board-only.ts`) and for auto-apply (`links.ts`).
- **Company boards (watchlist)**: catalogs in `orchestrator/src/server/config/career-boards-*.json` (Greenhouse 50, Lever 40, Ashby 20, Workday 25, SmartRecruiters 26, Keka 18, Zoho 19). A board only feeds jobs when selected for the user (`watchlist_selected_sources`) and when the saved search doesn't carry `watchlistSelectedSourceIds: []` (empty list = boards off; key absent = all selected). Since 2026-12-19 the 52 Lever/Ashby/Greenhouse boards are selected for the owner. Workday boards answer the server with 429 (a laptop too, 2027-01-02); Darwinbox is bot-protected (no list).
  - 2027-01-02: 48 Greenhouse and 10 Ashby companies with software jobs in India added. A posting first seen on a board in the last 48 hours is kept whatever its date (`newOnBoard`), so a newly added board's open jobs come in once. Postings outside the search's places are skipped before their details are requested. A Greenhouse posting on the company's own site gets its greenhouse.io address as application link: the closed check can then ask Greenhouse (an unverifiable posting expires after 45 days).
- Reposts: a newer repost updates the stored job's link and date; the repost check needs 80% text agreement (any change needs a replay over past jobs).
- Closed jobs: a liveness sweep (500 a day, cursor in a private setting) expires closed postings.

## Scoring

- One rubric, in Settings → Prompt Templates → "Job scoring prompt" (never in commits: it holds personal preferences). Don't add rules elsewhere: rescores never see run-level instructions.
- Model: Claude Haiku 5.5 at medium effort through the owner's subscription (`claude_cli`), ChatGPT as last resort. CLI calls are slimmed (own system prompt, isolated per-user HOME, prompt on stdin).
- `scorer.ts` `settleScore` adds the model's parts and applies the lowest cap.
- Pre-filter (`pipeline/steps/prescore.ts`): rules that cap without AI, each switched on only after checking against past AI scores (method in its notes: export scored jobs read-only, run `prescoreJob` over them in a temporary test, read every disagreement, never commit the test).

## Selection, tailoring, ready

- Each run takes its top `topN` (20) jobs scoring ≥ `minSuitabilityScore` (70), skipping jobs whose every link is a job board's (`board-only.ts`, kept in step with `NOT_OURS` in `apply-assistant/server/src/links.ts`).
- `processJob`: summarize + project selection, then the PDF → `ready`. Top-up (`services/automation/top-up.ts`) uses the same path.
- **Work-notes tailoring** (`services/tailored-experience.ts`, `work-notes.ts`, switch `WORK_NOTES_TAILORING=1`): rewrites experience bullets per job from the owner's work notes, with a fact check (a name or number not in that employer's sources drops the bullet). Bullet style rules are in the tailoring prompt: result first, plain units, tools in context, 25–40 words, no evaluation statistics.
- `tailoring-guard.ts`: removes unbacked skills/summary claims (owner only); a placeholder answer is asked again once, then tailoring fails.

## Work notes (private)

The owner's work notes are detailed notes on their past work. They are **not in this repo and must never be** (it's public). Where they are and how each part reaches them:

| Who | Where | How |
|---|---|---|
| Master copy | the Intast server data, `/srv/intast/data/context/*.md` on app-1 | edited there |
| Job Ops tailoring | `/app/data/work-notes/` in the `job-ops` container (copied from the master; re-copy when it changes) | `work-notes.ts`, only for the owner's jobs (`INTAST_USER_ID` / `WORK_NOTES_USER_ID`) |
| Apply server answers | private answer-bank key `profile.work_notes` | used when Claude drafts written answers; masked out of self-heal's evidence |
| Local sessions on the owner's laptop | `D:\development\intast-context\*.md` | read directly |
| Self-heal | no access on purpose | it fixes code, not answers, and its changes are public; the answer bank keeps the notes out of its evidence |

## Gmail and the tracking inbox

- Hourly Gmail sync (`ingestion/gmail-auto-sync.ts`, 3-day window). Fork logic sits in guard files (`match-guard.ts`, `gmail-retry.ts`); upstream files only carry call sites.
- The Google OAuth app must stay "In production": in "Testing", refresh tokens die after 7 days ("token refresh failed HTTP 400").
- Phone alerts for important mail through a self-hosted ntfy server (`gmail-alerts.ts`, per user switch, off by default).
- Interviews found in mail are pushed to the Intast app (`intast-push.ts`) for the owner only.
- `POST /api/post-application/inbox/:id/approve` moves a job's stage even backwards: use `stageTarget: "no_change"` for duplicate notices.

## Subscription logins

Per-user Claude (setup-token, sealed) and ChatGPT (Codex) logins under `<DATA_DIR>/llm-auth/<hash>/`, managed in Settings → AI → Models. Never set `CLAUDE_CODE_OAUTH_TOKEN` or `CODEX_HOME` globally; never copy one user's key or login to another tenant.

**Account order and limits** (2026-12-19, `subscription-auth/accounts.ts`, `account-chain.ts`, routes in `api/routes/llm-auth-accounts.ts`):
- Each user can add any number of extra Claude or ChatGPT accounts (up to 10 in all) and set the order and, per account, a 5-hour cap and a weekly cap in percent of that account's own windows. Saved in `<user's folder>/accounts.json`; extra logins live in `<user's folder>/accounts/<acc-id>/`, each with its own sealing key and usage tracking.
- Every AI call goes to the first account that is signed in and under both caps, then the next (`callThroughAccounts`). A limit hit pauses that account until its stated reset. A limit with no reset: with nobody waiting, one retry after a short wait, then five hours' rest (as before lists); with a person waiting, straight to the next account. After 3 failures that aren't limits the call stops, so a broken request can't spend every account. Images skip ChatGPT accounts; `skipProviders` (the apply server's daily Claude share used) skips Claude ones.
- Saving the list lifts that user's pauses, so a raised cap counts at once. Concurrent calls share one usage reading per account.
- Claude caps are checked from a usage reading (one tiny call, kept 5 minutes; skipped at 100/100). ChatGPT caps are checked by the Codex client on each call (`codex/usage-cap.ts`): windows up to 5 hours use the 5-hour cap, longer ones the weekly cap.
- Without a saved list, nothing changes: main provider first, the other as backup (`subscriptionFallback`), ChatGPT at `chatgptUsageCap`. A saved list replaces those two settings.
- Scoring pauses only when every signed-in account is out of room, until the earliest reset.
- The login routes take `?account=<id>`: the request then runs on that extra account (`runOnAccount` makes `getCliAuthScope()` return it; another user's account is refused).
