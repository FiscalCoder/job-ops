# Unattended applying: auto-apply, self-heal, keeper

The owner is offline from 2026-12-20 for about ten days and wants applications sent, finished and healed with nobody watching. As of 2026-12-19.

## Auto-apply (`apply-assistant/auto-apply/`)

- `auto-apply.sh` (systemd, every 10 min) gets a 200-minute Job Ops login (`token.ts`, run in the `job-ops` container), then runs `apply.ts` in the `auto-apply` image with `--network container:auto-apply-exit`. One round at a time (`flock` on `/opt/auto-apply/state/lock`).
- Switch: Job Ops → Settings → Automatic runs → "Apply to jobs by itself" (`GET/PATCH /api/automation`). On since 2026-12-14 evening.
- A round: confirmation emails for unconfirmed applications (`confirm.ts`) → hours check (09:00–22:00 IST) → exit IP check → Claude room (`claudeRoom`: stop at 90% 5-hour / 98% week; extra applications while the week is behind pace) → tasks employers set after the application (`tasks.ts`) → pick a job (`pick.ts`) → apply → record the outcome in `state/log.jsonl`.
- `pick.ts` decides which job and how many (protected from self-heal):
  - `LIMITS`: 15 sent a day, score ≥70, 3 restarts per job, 3 unconfirmed in a row stops the day, big employers once in 30 days.
  - `moreToday(pace, used)`: one more application per 2 points the week is behind its pace, up to +15.
  - Proven systems (Greenhouse, Lever, Ashby, Workday) rank 10 higher; a site behind a wall (captcha, board redirect) 10 lower; three walls in a row rest a site for the day.
  - The same job found twice (two sources) counts once.
  - `NO_JOB_LEFT`: nothing open before the quota → `topUp()` asks Job Ops to tailor 10 more (`POST /api/automation/top-up`; one at a time, not during the daily search, a failed job not again for a day).
- Extra runs by hand: `sudo systemd-run --unit=auto-apply-extra --collect --setenv=SEND=20 /opt/auto-apply/auto-apply.sh` (any hour).
- Before each deploy the image runs fake sites (`practice.mjs`, `practice-tasks.mjs`): a run that breaks them never ships.

## The extension's unattended mode (`extension/src/unattended/`)

- Started by `sidepanel.html?unattended=<jobIds>`. `helper.ts` builds the "help" object: answers dialogs, decides holds (`holdReason`, `SENSITIVE`, `overstatesDegree`), reads emailed codes and links (`/api/verification-mail`), creates and stores per-site accounts (sealed passwords, `site_accounts`).
- `wall.ts` recognises sign-in walls; a refused saved password goes through "Forgot password".
- JOIN (arbeitnow quick apply): arbeitnow's form only starts it; join.com emails a single-use 1-hour sign-in link, and `finishOnJoin` waits for it and fills JOIN's steps. Only JOIN's Submit counts.
- **Look run** (`?look=<jobId>`, storage `lookRun`): opens an emailed "finish your application" link, fills and clicks through every step, stops before the final Submit, never changes the attempt and never expires the job. The trace is what self-heal reads. The link's secret parts are cut from every trace event and saved page (`hideInTrace(secretsOf(link))`).

## Post-application steps

- Done by auto-apply: JOIN links (as above), tasks employers set after the application (`tasks.ts`): any email asking for something, matched to a job that went through Workday, has that Candidate Home looked at once a day (two tries) until its list is clear (`state/task-tries`: `<id> <day>` or `<id> clear`; `state/task-done`: nothing left auto-apply could do). Questionnaires are answered through `/plans/:jobId/page`, a policy to acknowledge is ticked; tests, offers and anything unknown are told to the phone every day. An asking email with no Workday behind it is told once.
- Found by self-heal: `self-heal/finish-mails.ts` (in `job-ops`) → `server/src/tools/finish-mails.ts` groups "finish your application" emails per site into `finish:` issues, ranked among the failures by how many applications wait on them. On such an issue `heal.sh` gets the link and job (`finish-link.ts`, link kept only in shell variables), runs a look run through auto-apply, and Claude writes the automation from what the site showed.
- Old JOIN applications from before the fix get a fresh link only in the daily reminder (~08:00 UTC); finishing them needs a run within an hour of it (not built).

## Self-heal (`apply-assistant/self-heal/`, README there)

- `heal.sh` (hourly at :20): pulls the branch, builds the sealed `self-heal` image, builds the report (`server/src/tools/heal-report.ts` in the apply server: every application of the last days with outcome, reason, timings and pages), merges finish-email issues, puts back held jobs whose cause is fixed (`release-holds.ts`), picks a problem (`pick.ts`), writes masked evidence, runs Claude (Opus leads; Haiku finds, Sonnet writes) with a lab for commands and a real browser, checks the change (`guard.ts`, tests, `heal.test.sh`), publishes, follows the fixed job.
- **Choosing** (`pick.ts`):
  - Open issues sorted by applications lost; slow fields only when common; "not for code" reasons (`NOT_CODE`: captcha, missing saved answer, sign-in walls, board redirects, look runs …) are skipped.
  - Urgent ("nothing is getting through"): the last 3 applications all failed for a code reason; it works at once on the issue holding those applications (`report.blocking`), within the 5-hour window's last tenth.
  - Rounds: the first 3 in 24 hours need a fair share left (5-hour < 60%, week < 90%). More need the week behind its pace, up to 6 a day, or up to 20 (`ROUNDS_BEHIND`) while behind pace.
  - After a fix the job goes first in auto-apply (`state/first`), and the next round works on whatever holds it next (up to 3 rounds).
- Private files on the server (`/opt/self-heal/io/private/`): `ISSUES.md`, `DECISIONS.md`, `history.log`, `state.json` (tries, fixes, rounds), `room.json` (last pace reading).
- Public trail: `apply-assistant/SELF_HEAL_LOG.md` and its commits; `KEPT_FIXES.md` lines.

## Keeper (`apply-assistant/keeper/`)

Infrastructure watcher every 5 minutes with fixed looks and actions (containers, exit, disk). Claude diagnosis at most 2 a day, the same problem once in 20 hours. Code faults go to self-heal through `/opt/self-heal/io/private/from-keeper.json`.

## Claude pacing

- Live usage: Job Ops reads the CLI's rate-limit windows (`subscription-auth/claude-usage.ts`) and `claude-pace.ts` decides: `weeklyTarget` = share of the week passed (98% in the last day); `go` when usage is under it and the 5-hour window under its cap (50–95%, rising toward the reset). `GET /api/llm-auth/claude/pace` serves `{usage, pace}`.
- Readers: self-heal (`claude-login.ts` → `room.json`), auto-apply (`claudeRoom`), Job Ops scoring (backs off to the reset when a limit is hit, then catches up).
- With an account list (Settings → AI → Models → "Account order and limits"), `pickClaudeAccount` reads every signed-in Claude account. Self-heal, keeper and the pace use the first account behind its weekly pace (so spare weeks get used), else the first under its caps. Usage is read as a share of that account's caps, so the same limits (90% window, 98% week, 60/90 fair share) apply to the part the owner allowed. `go` is true while any Claude account is behind its pace. Self-heal says which account it used in `room.json` (`account`).
- Scaling with every account: `/claude/pace` also returns `behind` (points of one plan's week that all Claude accounts are behind their pace) and `weight` (plans allowed: each account's weekly cap / 100). Auto-apply's extra applications are `behind / 2`, up to 15 per plan (`moreToday`). The apply server's daily Claude cap is `APPLY_DAILY_CLAUDE_TOKENS` × `weight`, doubled while behind pace (`server/src/claude/daily-limit.ts`, read every 10 minutes). The cap counts input + output tokens only; form filling used about 2.7M a day in mid-December.
- Where it went in the week to 2026-12-19: scoring ~29M tokens (Haiku), auto-apply ~17M (Haiku + Sonnet), tailoring and email ~12M (Sonnet), self-heal ~4–5M Opus tokens a round. Interactive Claude Code sessions on the same account count too and were the largest share that week.
