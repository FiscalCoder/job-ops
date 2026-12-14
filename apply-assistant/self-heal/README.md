# Self-heal

Every two hours the server looks at how the last three days' applications went and, when code can
help, has Claude fix one problem.

| | |
|---|---|
| Nothing is getting through (the last 3 failed, code at fault) | worked on at once |
| Anything else | one fix a day, at night; more on the last day before the weekly Claude limit resets |
| A fault the server's watch found in the code (`keeper/diagnose.py`) | before the others |
| The same problem | at most 2 tries |

1. **Report** (`server/src/tools/heal-report.ts`): every application's outcome, the reason, the failed
   steps, the slowest fields, silences, time waiting for Claude, jobs that never got their turn, runs
   that died. Your answers and employers' names are masked.
2. **Recordings** (`server/src/tools/heal-evidence.ts`): every event, field time, saved page, screenshot,
   Claude call and server log line of those days, for all applications, masked (screenshots can't be;
   only Claude sees them), and the code's last changes. Deleted after the round.
3. **Claude** edits a copy of the code with your own subscription. Opus 5.5 (high effort) finds the cause,
   decides the fix and reviews it; Haiku searches and Sonnet writes for it (`helpers.ts`). If Opus is
   busy, Sonnet leads. It searches the recordings and runs what it likes in the **lab** (`lab.ts`): a
   second container with the code, tests, a browser and the recordings, and no internet, login or way
   to change the code. It can't reach your data or the server. What it found is kept for its next try.
4. **Guard** (`guard.ts`) refuses: edited or removed tests, removed send rules or limits, sign-in,
   password, database, deploy and self-heal files, network calls, private texts, large changes, and any
   fix without a new test.
5. **Check**, on a sealed network and with no login: the new test must fail on today's code; then every test,
   type and simulated site must pass with the fix.
6. A fix to the extension counts as live once the applying browser is built anew with it.
   **suggest** mode keeps the patch in `/opt/self-heal/fixes`. **live** mode pushes it, waits for the
   deploy, and takes it back if the server isn't healthy after it.
7. **Put back** (`server/src/tools/release-holds.ts`): once a fix is live, the jobs it was made for are
   taken off hold, to be applied to again. Each round also puts back jobs held a day ago because
   Claude's share was spent. Never one that may have been sent or that you sent yourself, and at most
   twice per job.

`SELF_HEAL_LOG.md` (in `apply-assistant/`) says what was changed; `KEPT_FIXES.md` lists fixes that must stay.

Install: the deploy runs `install.sh` (`deploy-auto-apply.yml`). Run now: `sudo systemctl start self-heal`. Log: `journalctl -u self-heal`.
Stop: `sudo systemctl disable --now self-heal.timer`. Live: put a GitHub deploy key (write) at
`/opt/self-heal/push_key` and set `MODE=live` in `/opt/self-heal/config`.

The report alone: `docker exec apply-assistant node --import tsx server/src/tools/heal-report.ts --user <id> --days 3`.
