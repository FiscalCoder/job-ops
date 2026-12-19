# History: decisions and why

Dated, oldest first. Commit ids are on the fork branch `feature/credit-savings-remote-focus`.

## 2026-10

- **10-19**: research done (`AUTO_APPLY_RESEARCH.md`, `PHASE1_GREENHOUSE_PLAN.md`). Greenhouse first (public form schema, one page, no accounts), Workday next. Design: the apply server holds all data and makes AI calls; the extension fills and does all third-party lookups from the owner's own connection. Zero upstream edits.
- **10-20**: Ashby and Lever added; run traces and the apply kit. SmartRecruiters deliberately not built (DataDome).
- **10-21**: Phase 1 complete (tracked tabs, Tell agent, remembered answers, progress). Workday W0–W2. RemoteOK removed (paid Apply button, reposts).
- **10-22/23**: generic filler for company sites; site recipes; multi-user (every row per user); Claude operating a field with screenshots, capped per field and per application.
- **10-28**: one scoring rubric, in the prompt only (rules in three places had contradicted each other).
- **10-31**: rule "fallbacks, not rewrites" after one site's fix risked others. Autopilot built; the owner wants it hands-off.

## 2026-11

- **11-03**: shadow-DOM reading, one element finder (`locate.ts`), reveal of hidden sections.
- **11-04**: alternatives evaluated (`ALTERNATIVES_EVALUATION.md`): keep this stack, port pieces as fallbacks. Maximum automation: fill and flag, never stop on legal/eligibility questions. Pipeline discovery traffic from the server allowed.
- **11-06**: "Claude for discovery, code for filling".
- **11-07**: Job Ops UI stays upstream; new displays go in Apply Copilot. Watchlist catalogs added (103 product companies).
- **11-11**: moved to Oracle `app-1` behind a Cloudflare Tunnel. AI call log and applied clean-up.
- **11-27**: subscriptions instead of API keys, per user (DeepSeek balance ran out 11-25; the Anthropic key expired). Daily search at 21 and 03 UTC so each run gets its own 5-hour window.
- **11-30**: Gmail phone alerts through self-hosted ntfy.

## 2026-12

- **12-02**: freehire added (link fallback, upstream PR); pre-filter rules after checking against real scores; repost check tightened; personal data that had reached commits was removed and history rewritten (the repo is public).
- **12-13**: plan for unattended applying during the trip. Unattended mode, site accounts, verification mail, AI fallback chain; first unattended application. Weekly Claude limit to be used up just before reset (`claude-pace.ts`). LinkedIn and Naukri out of the saved search. ChatGPT only as last resort.
- **12-14**: self-heal built and switched to live (pushes its own fixes); exit through a home connection (fail-closed); auto-apply, keeper and backups live; auto-apply switched on (first server application on Greenhouse in 47 s). Rules: 15 successful a day, held ones don't count; legal declarations ticked; never a no-AI-used claim; best estimates when away except the listed exceptions; generic fixes.
- **12-15**: self-heal rounds any hour (6 a day), issues and decisions files; big employers once a month; sign-ins never a reason to hold.
- **12-17/18**: work-notes tailoring built, then switched on; base resume rewritten; retailor timer for the backlog.
- **12-18/19**: JOIN's emailed link finished automatically; Workday questionnaire tasks; finish emails become self-heal issues; the user's rule that post-application steps belong to auto-apply.
- **12-19**:
  - Look runs: self-heal sees an emailed finish link's real pages through auto-apply, stopping before Submit (bdac3601).
  - Self-heal no longer raises "nothing is getting through" for board-redirect holds, and urgent rounds take only the issue holding the latest applications (2c19cfaf).
  - Daily top 20 only jobs auto-apply can open; top-up of 10 when ready runs dry (b23a42a7). 52 company boards selected; Workday boards tried and taken off again (429).
  - Spare Claude used dynamically: self-heal hourly, up to 20 rounds while the week is behind pace; finish issues ranked by applications waiting; auto-apply up to 30 a day while behind pace (dfcddf71).
  - This context folder written.
  - Any number of subscription accounts with an order and per-account 5-hour and weekly caps, shared by every AI task, scoring and self-heal; the empty DeepSeek API fallback removed from the owner's settings.
  - Audit of the accounts list: fixed a Claude-skip that walked every Claude account, short pauses that could start extra daily searches, raised caps that stayed paused, a broken request that could spend every account, parallel usage readings. Extra applications, self-heal's account and auto-apply's daily Claude cap now grow with every account's spare week.
