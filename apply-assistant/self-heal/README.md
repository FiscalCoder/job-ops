# Self-heal

Every hour, day and night, the server looks at how the last three days' applications went and,
when code can help, has Claude fix one problem.

| | |
|---|---|
| Nothing is getting through (the last 3 failed, code at fault) | worked on at once |
| Anything else | the one that cost the most applications first (a site's "finish your application" emails count the applications waiting on them); at most 6 rounds in 24 hours, up to 20 while Claude's week is behind its pace |
| Claude | the first 3 rounds leave applying its part of the limit (window under 60%, week under 90%); the others need Claude to spare |
| A fault the server's watch found in the code (`keeper/diagnose.py`) | before the others |
| A field that's only slow | once 3 applications have it |
| The same problem | at most 2 tries |
| The job a fix was about | tried first; from 9:00 to 21:00 at once, and when something else holds it, the next round starts then and works on that, up to 3 rounds one after the other (`follow_up`, `pick.ts`) |

What it writes down, on the server only (this repository is public), in `/opt/self-heal/io/private`:

- `ISSUES.md`: every issue it ever saw: open, fixed, needing a person, or not for code. One that isn't
  worked on now stays there for a later round, also the faults Claude notices on the way (`ISSUE:`).
- `DECISIONS.md`: each round: what it chose and why, what it left, the cause, the fix, the proof, how it ended.

1. **Report** (`server/src/tools/heal-report.ts`): every application's outcome, the reason, the failed
   steps, the slowest fields, silences, time waiting for Claude, jobs that never got their turn, runs
   that died. Your answers and employers' names are masked.
   Also emails that ask to finish an application nothing finished ("Complete your application", a
   Workday task), from Job Ops' inbox (`finish-mails.ts`, grouped in `server/src/tools/finish-mails.ts`):
   one issue per site, after what stops applications and before what's only slow. Finishing them is
   auto-apply's job (`auto-apply/tasks.ts`, the controller's `finishOnJoin`); self-heal adds a site to
   that when 3 or more applications wait there, or with fewer when the fix is small and sure.
   Before Claude looks at such an issue, auto-apply's browser opens the latest of those emails' link
   (`finish-link.ts` finds it in Gmail; `auto-apply.sh` with `LOOK_JOB`/`LOOK_LINK`, through the home
   connection, never this server's address): a look run fills and goes through every step and stops
   before the final Submit, never changing the job. What it saw is in the recordings; the link itself
   is never written to a file or the log, and its tokens are cut out of the trace.
2. **Recordings** (`server/src/tools/heal-evidence.ts`): every event, field time, saved page, screenshot,
   Claude call and server log line of those days, for all applications, masked (screenshots can't be;
   only Claude sees them), and the code's last changes. Deleted after the round.
3. **Claude** edits a copy of the code with your own subscription. Opus 5.5 (high effort) finds the cause,
   decides the fix and reviews it; Haiku searches and Sonnet writes for it (`helpers.ts`). If Opus is
   busy, Sonnet leads. It searches the recordings and runs what it likes in the **lab** (`lab.ts`): a
   second container with the code, tests, a browser and the recordings, and no internet, login or way
   to change the code. It can't reach your data or the server. What it found is kept for its next try.
   The failed page and its applications are files in `/evidence/problem` it searches, not part of every
   turn; at most 100 turns; a refused fix goes on in the same conversation (`--resume`). What each run
   used, per model, goes to `history.log` and `DECISIONS.md`.
4. **Guard** (`guard.ts`) refuses: edited or removed tests, removed send rules or limits, sign-in,
   password, database, deploy and self-heal files, network calls, private texts, large changes, and any
   fix without a new test.
5. **Check**, on a sealed network and with no login: the new test must fail on today's code; then every test,
   type and simulated site must pass with the fix.
6. A fix to the extension counts as live once the applying browser is built anew with it.
   **suggest** mode keeps the patch in `/opt/self-heal/fixes`. **live** mode pushes it, waits for the
   deploy, and takes it back if the server isn't healthy after it. If someone published meanwhile, the
   fix is tested again on top of that and then pushed.
7. **Put back** (`server/src/tools/release-holds.ts`): once a fix is live, the jobs it was made for are
   taken off hold, to be applied to again. Each round also puts back jobs held a day ago because
   Claude's share was spent. Never one that may have been sent or that you sent yourself, and at most
   twice per job.

`SELF_HEAL_LOG.md` (in `apply-assistant/`) says what was changed; `KEPT_FIXES.md` lists fixes that must stay.

Install: the deploy runs `install.sh` (`deploy-auto-apply.yml`). Run now: `sudo systemctl start self-heal`. Log: `journalctl -u self-heal`.
Stop: `sudo systemctl disable --now self-heal.timer`. Live: put a GitHub deploy key (write) at
`/opt/self-heal/push_key` and set `MODE=live` in `/opt/self-heal/config`.

The report alone: `docker exec apply-assistant node --import tsx server/src/tools/heal-report.ts --user <id> --days 3`.
