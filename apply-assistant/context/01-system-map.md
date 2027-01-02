# System map

As of 2026-12-19. Check the code and the server before relying on a detail.

## The pieces

| Piece | What it is | Where |
|---|---|---|
| **Job Ops** | Upstream app (DaKheera47/job-ops) plus fork additions: finds jobs, scores them, tailors a resume per job, tracks applications, reads Gmail | `orchestrator/`, `shared/`; container `job-ops`, port 3001 inside |
| **Apply server** ("apply-assistant", "Apply Copilot") | Plans answers for each form, keeps the answer bank, site accounts, traces, attempts, Claude calls | `apply-assistant/server/`; container `apply-assistant`, port 3006 |
| **Extension** | WXT Chrome extension that fills forms (side panel, autopilot, unattended mode, look runs) | `apply-assistant/extension/` |
| **Auto-apply** | Runs the extension in headless Chromium on the server, one round every 10 minutes, 09:00–22:00 IST | `apply-assistant/auto-apply/`; `/opt/auto-apply` on the server |
| **Exit** | Container `auto-apply-exit`: every employer page goes out through a home broadband connection over Tailscale, never the server's IP. Fails closed (iptables): no exit, no internet | `apply-assistant/auto-apply/docker-compose.yml` |
| **Self-heal** | Hourly: reads the last days' applications, picks one problem, has Claude (no internet) fix it with a test, publishes through a guard | `apply-assistant/self-heal/`; `/opt/self-heal` on the server |
| **Keeper** | Every 5 minutes: keeps the infrastructure up with fixed rules (Claude only for diagnosis, 2 a day); hands code faults to self-heal | `apply-assistant/keeper/` |
| **Retailor** | 07:30 IST: gives older ready jobs work-notes bullets (backlog only) | `tailored-experience.daily.ts`, installed by `auto-apply/install.sh` |

## Server

- Oracle Cloud VM `app-1` (arm64, 2 OCPU / 12 GB), reached as `ssh oracle`, behind a Cloudflare Tunnel (no open ports). Moved there from a Hostinger VPS on 2026-11-11; infrastructure as code lives in a separate private repo.
- Public URLs: Job Ops `https://job-ops.hueint.com`, apply server `https://apply.hueint.com`.
- Checkout and `.env`: `/opt/actions-runner-jobops/_work/job-ops/job-ops`. Job Ops data: `/app/data` in the container (`jobs.db`, PDFs, `llm-auth/`, `work-notes/`). Apply-server data: `data/apply-assistant/` (`apply.db`, `traces/`, `ai-calls/`).
- **Several people share this Job Ops.** Each has a tenant; server-side queries must filter `user_id` (and tenant). The apply server keeps everything per user too.
- Daily search runs each tenant's saved search named in `DAILY_SEARCH_PRESET` at `DAILY_SEARCH_HOURS` (UTC, in the server `.env`; 21 and 03 as of 2026-12).
- Timers on the server (systemd): `auto-apply.timer` (every 10 min), `self-heal.timer` (hourly at :20), `keeper.timer` (5 min), `retailor.timer` (02:00 UTC), backups.

## Deploys

- Branch `feature/credit-savings-remote-focus` on the fork (remote `fork`), self-hosted runner on app-1. Pushing deploys:
  - `deploy-credit-savings-remote-focus.yml`: Job Ops image (ignores `apply-assistant/**`, root `*.md`, `.claude/**`).
  - `deploy-apply-assistant.yml`: the apply server (ignores the extension, auto-apply, keeper, self-heal and `*.md`).
  - `deploy-auto-apply.yml`: auto-apply image, keeper, self-heal timers, the extension build; runs the fake-site practice runs (`practice.mjs`, `practice-tasks.mjs`) and `heal.test.sh` in the image first.
- Self-heal pulls the branch at the start of each round, so changes to `self-heal/*.ts` and `prompt.md` reach it without a deploy.
- Self-heal pushes its own fixes with a deploy key; expect its commits on the branch (rebase, don't force-push).

## A job's life

1. **Found**: the daily search reads sources (Indeed, freehire, arbeitnow, Hacker News, startupjobs, Remotive; LinkedIn and Naukri are off in the saved search since 2026-12-13) and the selected company boards (watchlist: Lever, Ashby, Greenhouse). Import gates drop wrong locations and reposts.
2. **Scored** by Claude Haiku through the owner's subscription (`claude_cli`), against one rubric in Settings → Prompt Templates. A rule-based pre-filter caps clear misses without AI (`pipeline/steps/prescore.ts`).
3. **Selected**: each run moves its top 20 (`topN`) scoring ≥70 to tailoring, skipping jobs whose every link is a job board's (`pipeline/steps/board-only.ts`).
4. **Tailored** (`processJob`): summary, headline, skills, and work-notes experience bullets, then a PDF → status `ready`.
5. **Queued**: the apply server's `/queue` lists ready jobs with where to apply (`server/src/links.ts` `openLink`: the known ATS posting, else the application link, else the job page; never LinkedIn/Indeed/Naukri and other boards).
6. **Applied**: auto-apply picks the best open job (`auto-apply/pick.ts`), checks the exit IP, opens `sidepanel.html?unattended=<jobId>` in the extension, which navigates to the form and fills it page by page, then submits once. Outcome: submitted / unconfirmed / held (with a reason) / offline.
7. **Topped up**: when no job is left before the day's quota, auto-apply calls `POST /api/automation/top-up` and Job Ops tailors the 10 best openable jobs still in discovered.
8. **After sending**: Gmail sync reads the replies. Confirmation codes and links are read by `/api/verification-mail`; "finish your application" emails are handled by auto-apply (JOIN links, Workday tasks) or become self-heal issues.
9. **Healed**: what held a job becomes an issue in self-heal's report; once fixed, held jobs are put back and retried first.

## How a form gets filled

On the phone (`extension/src/phone/`, a Violentmonkey script for Firefox on Android, since 2027-01-02): the Lever and Ashby drivers run unchanged on a small stand-in for the browser commands they use (`page.ts`). It fills from the server's plan and tailored PDF, never presses Submit, and marks every copy of the posting applied on the site's thank-you page. The auto-apply deploy builds it and puts it at `/phone.user.js` on the apply-assistant server; Violentmonkey updates itself from there. `fenix://open?url=<encoded https address>` opens a page straight in Firefox for Android (ntfy's buttons pass it on; https only). Build by hand: `node src/phone/build.mjs <out.user.js>` in `extension/`; test: `node e2e/phone.e2e.mjs`. Jobs that want the owner's own account (Google, Microsoft, Apple, IBM) start from Apply Copilot's "On your phone" list (`server/public/phone.js`): the script remembers the tapped job for three hours and fills that site's pages with the general filler, one tap a page. So does any other company's form from that list: the script may run on every https site (not on sign-in pages, LinkedIn, Indeed or Naukri), and does nothing without a job started there. From the moment a form is filled there, the job's timeline gets it (`phone-started`, `phone-filled`, `phone-failed`, `phone-changed` for what the owner corrected, `phone-ended`, and the page when something was left): look there before asking the owner for a screenshot. Nothing is recorded about other pages.

Order per page and per field (fallbacks, never reordered): site driver (Greenhouse, Lever, Ashby, Workday, …) → generic driver → saved site steps (recipes) → Claude. Claude is mostly for discovery (what a field is: page map, closer read), then deterministic code fills. Claude calls go through the owner's subscription via Job Ops `POST /api/llm/claude-messages`, with daily token caps (`APPLY_DAILY_CLAUDE_TOKENS`) and a per-application budget.

## Where to look when something went wrong

- A job's full trail: apply server `GET /trace/jobs/<jobId>/export`, or tables `trace_events` / `trace_snapshots` (DOM snapshots under `data/apply-assistant/traces/`).
- Auto-apply: `journalctl -u auto-apply`, state in `/opt/auto-apply/state` (`log.jsonl` has every try with outcome and reason).
- Self-heal: `journalctl -u self-heal`, `/opt/self-heal/io/private/` (`ISSUES.md`, `DECISIONS.md`, `history.log`, `state.json`, `room.json`).
- Claude use: Job Ops table `llm_usage` (by feature), apply server table `ai_calls`, live pace from `GET /api/llm-auth/claude/pace`.
