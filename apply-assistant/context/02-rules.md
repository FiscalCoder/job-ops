# Standing rules

These come from the owner, given over time (dates in [06-history.md](06-history.md)). Follow them unless the owner changes them.

## Working on the code

- **Fallbacks, not rewrites.** When one site fails, add a step after what already works (old way first, then the new one). Never reorder or replace behaviour other sites rely on. Keep every existing e2e suite passing unchanged. If a stricter rule is unavoidable, say so.
- **Generic fixes.** Ask what class of problem it is and fix it in shared code, so the same issue on another site is fixed too. Test a second variant and the cases that worked before. Add a safety net for the class (for example a no-progress stop), not only for one cause.
- **Deterministic first, Claude for discovery.** When a trail shows a Claude call, first ask whether plain code should have caught it, and fix that. Prefer cached discoveries (page maps, site recipes, remembered picks) over repeat calls.
- **Job Ops stays close to upstream.** New screens go in the Apply Copilot side panel, not in Job Ops pages. Server additions to Job Ops are new fork files plus one-line hooks in upstream files. Never run a formatter over a whole upstream folder: format only the files you changed.
- **Only touch your own files.** Other sessions work in the same checkout. Run Biome only on files you changed; `git add` explicit paths, never `-A`; check `git diff --cached --stat` before committing. Never commit `FREEHIRE_*.md` (private notes at the root).
- **Tests before pushing.** Read the test result before pushing; never chain tests and push in one command. Add a line to `apply-assistant/KEPT_FIXES.md` for each real-site fix, naming the test that guards it.
- **Commit messages** use conventional types (`feat`, `fix`, …), say what changed for the applications and why.
- **Alerts to the phone** come in two kinds (2027-01-02, the owner was flooded): `tell` only for what needs the owner (an employer asks something, a task of theirs, a fault the keeper couldn't fix), `inform` for everything else, which goes to the `<TOPIC>-updates` topic without a sound.
- **No personal data in the repo** (it is public): see [README.md](README.md). Use made-up names and `example` addresses in tests.

## The network

- **No ad-hoc lookups or scraping of third-party sites from the server's IP** (it's static; a flagged IP would hurt everything). Employer pages open only through the exit (home connection) or the owner's own browser.
- Pipeline discovery traffic from the server is allowed: Job Ops sources, watchlist board APIs, ATS closed-posting checks (owner, 2026-11-04). Never bulk-resolve freehire redirects on the server (works around their paywall).
- **Never bypass bot protection**: captchas, DataDome, Cloudflare challenges, image captchas, SMS codes. Hold the job instead. SmartRecruiters' apply pages and Darwinbox's API sit behind such protection, so they aren't automated.
- Workday's job-list API (CXS) answers the server with HTTP 429 (2026-12-19): don't select Workday watchlist boards from the server.

## What the applier may do

- **Maximum automation.** Fill everything the saved answers allow; low-confidence answers are filled and flagged, not held. Never add a gate that pauses for a whole question type.
- **Answers come from what the owner saved** (answer bank, resume, work notes). When away, a missing answer gets the best estimate, except: criminal record, work rights, degrees/certificates/grades, signatures, and "no AI was used" statements. Those are never estimated.
- Legal declarations (information true and correct, privacy, terms, sanctions) are ticked. Background questions (conflicts of interest, disputes, dismissals) get the clean answer from the saved key. Work rights, visa, pay, health, disability and criminal record are answered from saved answers only.
- **Never claim no AI was used** in the application: the resume and some answers are AI-written, so it would be false. Agreeing not to use AI in future interviews is saved and fine. A job that requires the no-AI statement is skipped and doesn't take a daily slot.
- **Degrees**: when a list has no exact match, the closest match is fine (never a doctorate). Answers must not claim tools the owner hasn't used: say the nearest real work, then how they'd do it.
- **Submit once.** "sending" is saved before the click; never click Submit twice. Only press buttons a person would see and press.
- **Never LinkedIn, Indeed or Naukri** (no logins, no applying there). Jobs only on such boards are skipped, not held.
- **Offline is never "job closed".** A job is expired only when the page really says it's gone.
- Daily limits: 15 successful applications a day (held and closed ones don't count), more on days Claude's week is behind its pace (up to 30); one application a month at the biggest employers (`BIG` in `auto-apply/pick.ts`) plus per-company limits (`company_limits`).
- A stuck job is held and the next one starts, always.
- Sign-ins shouldn't hold a job: a refused saved password goes through the site's "Forgot password" and the emailed link, and a new per-site password is stored sealed.

## Self-heal's own limits

- Its Claude has no internet. Employer pages reach it only as recordings or look-run traces.
- It can't change: sending, sign-ins, passwords, who sees what, spending caps, the database, `server/src/tools/` (its own report), `auto-apply/pick|token|practice`, `self-heal/` itself, dependencies, deployment. Lines that hold an application (`hold(`, captcha, limits, `NOT_CODE`, …) can't be removed. Changes are limited in size and need a new unit test. See `self-heal/guard.ts`.
- One problem a round, at most two tries per problem, a fix only for a cause it has seen.
- Post-application steps are done by auto-apply. Self-heal finds sites whose "finish your application" emails nothing handles yet and adds them to auto-apply when 3+ applications wait there, or fewer when the fix is small and sure. A **look run** shows it the real pages first.
- Bugs in self-heal itself are for a person (or an interactive session) to fix.

## Claude usage

- Everything runs on the owner's Claude subscription (and a shared ChatGPT account as last resort, never past 50% of its limit), never a paid API key.
- The weekly limit should be used up just before it resets, with room left in each 5-hour window for the owner until the end (`claude-pace.ts`). Applying stops at 90% of the 5-hour window and 98% of the week.
- Spare limit goes to more self-heal rounds and more applications, decided from live usage each time (see [03-unattended-applying.md](03-unattended-applying.md)).
- Extra subscription accounts, their order and their caps are set in one place (Settings → AI → Models) and shared by every AI task and self-heal. Never route around that list in code.
- Saving answer-bank keys used to re-plan every queued form; it no longer does, but avoid bulk re-plans.
