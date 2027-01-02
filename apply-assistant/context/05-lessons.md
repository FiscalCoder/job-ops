# Lessons learned

Pitfalls already hit, so nobody hits them again. Newest topics are not first; search the page.

## Browsers and pages

- **Hidden tabs**: Chrome slows timers in a hidden tab to once a second, and doesn't draw a tab behind another window; Puppeteer's click waits for drawing forever. `keepDrawn` in `run-tab.ts` fixes it. Playwright keeps every page awake, so our e2e can't see hidden-tab bugs: try those with `puppeteer-core`.
- A one-field slowness is rarely about that field: compare all the steps first.
- Two fillers typing at once, a cookie banner over a list, a question that only appears after an answer, Next clicked twice when a background read came back, late or greyed buttons: all seen on real sites (2026-12-14).
- A hidden upload box made an endless page loop: there's now a general stop after 10 restarts.
- `"indeed"` inside a link's `utm_source` once blocked real Apply links: match hosts, not substrings.
- Word matches inside words, the job's country beating the country named in the question, tick-box groups read as empty: all produced wrong answers once (2026-12-14).
- Pages that keep one alert area across steps of a one-page wizard: an old notice from step 1 can count as a new refusal on step 2.
- A page redrawn right after an email confirmation ("detached Frame") loses the run: re-read the page.
- Pop-ups (alert/confirm) froze runs until they were answered automatically.
- Ashby and Lever may show a captcha after Submit: count those as unconfirmed, not failed.
- Ashby and Lever refuse the server's browser even when the owner solves the captcha in it and presses Submit, also on a fresh page (2027-01-02: Ashby 1 of 1, Lever 2 of 2; Lever answers HTTP 400 "error verifying your application" and sends the form back empty). The owner's own phone browser got both Lever postings through. So these go to the phone (`extension/src/phone/`), not to a remote view of the server's browser.
- A supervised run takes the emptied form after a refused Submit for a new page and fills it all again: to the owner that looks like a loop.
- One posting can be in the queue under two company names (the employer and its parent): `sent-copies.ts` compares names, so it misses these. The posting's id in the address is the same.
- The deploy runs the scripts' tests on the server itself: a test that doesn't set its own `OUTBOX` writes to the owner's phone. self-heal's sent 5 pretend alerts with every deploy (175 of 224 alerts on 2027-01-02).
- Workday's Candidate Home showed a "Security Check" to headless Playwright on the laptop; a visible window loaded normally.
- Greenhouse: Location is `input_text` in the API but an async react-select on the page; the phone country select shows only "+91".
- iCIMS dropdowns type into their own `.dropdown-search` box; "— Make a Selection —" is never a choice.
- Closed shadow roots and canvas widgets can't be read (only screenshot clicks).
- Claude typing into a dropdown through its element tool put the text into the last focused text box (open self-heal issue, 2026-12-19).

## Planning and answers

- **A pre-check spends the job's Claude budget**: check the page the run will use, not only the stored plan.
- Drafts saved per field id weren't reused on the company page's copy of the same question.
- Remembered list picks (`choice_picks`) are reused only where the shown list has that choice; a corrected pick is forgotten.
- Claude's mapping at 40% confidence picked the wrong answer key when the field's choices weren't readable at plan time.
- A "worked" recipe can be wrong (Mastercard): it's marked failed on its next failed use.

## Self-heal

- Plain Node runs self-heal's `.ts` files: imports must be type-only or end in `.ts`. A value import from `../server/src/...js` fails with `ERR_MODULE_NOT_FOUND`. Run a real round (`node --no-warnings self-heal/heal.ts pick`) after changing it.
- Its "nothing is getting through" check once fired on an empty queue that ended on board-redirect holds, then skipped the Claude-limit check for an unrelated issue (fixed 2026-12-19: board holds are `NOT_CODE`, urgent only for the issue holding those jobs).
- Finish-email issues count 0 failed applications, so placed after all failures they never came up (fixed 2026-12-19: ranked by applications waiting).

## Job Ops

- Naukri's search results carry only excerpts; short descriptions scored too high until full postings were fetched.
- StartupJobs maps "Bengaluru" to Kerala; "Bangalore" is right.
- Naukri's 40-per-run cap took the first 40 in search order and starved later cities: round-robin before capping.
- The daily search's top 20 went to LinkedIn-only jobs while jobs with company links waited (fixed 2026-12-19).
- Oracle Recruiting answers its validation-only calls with 400 even when all is well ("IRC-Education Validation Successful (IRC--1)"): no failure. "ORA_ATTACHMENT_LIMIT_EXCEEDED" means earlier tries left files on the draft.
- A field that shows the right text isn't always answered: Oracle's lists keep typed text that was never picked, and say so only at Submit (`aria-expanded` or `aria-invalid` still true).
- Workday was down for everyone on the afternoon of 2027-01-02 (406, "currently unavailable"): such jobs are put back a day later by themselves.
- Eightfold opens a "Data Privacy Agreement" window as a file is attached; until its button (I Agree, or Confirm) is pressed the resume isn't in. Some say in it that job recommendations come by email: a notice with no way out, needed to apply, and the owner OK'd it. Marketing or a newsletter is still never agreed to.
- This repo is public: sample values in tests are made up, never copied from a trace (postal code, city, phone).
- Company boards write places short ("Pune", "Bengaluru - BLR1", "Remote - India"): the location filter dropped them until 2027-01-02 (`cityIsIn`, `saysRemote` in `shared/src/job-matching-guards.ts`).
- The 52 boards selected on 2026-12-19 brought 2 jobs in two weeks: mostly US companies, and the 24-hour window hid every job that was already open.
- A watchlist board list of `[]` in a saved search silently switched all company boards off for two months.
- DeepSeek ran out of balance (402) and the fallback only triggered on 429: a paused run sat "running" for days.

## AI token use (audit 2026-12-19)

- Usage is in `llm_usage` (Job Ops, every feature, all providers) and `ai_calls` (apply server, with payloads gzipped beside the DB). Filter `created_at` as ISO text.
- The Claude CLI writes each whole prompt to its cache, so `prompt_tokens` is mostly cache writes. Only the system message is a reusable prefix: put what's the same on every call there (scoring's profile; experience bullets' rules, resume and work notes), the per-job part in the user message.
- Scoring's output (~4k tokens a job) is medium-effort reasoning, kept on purpose: low effort got a salary conversion wrong.
- A picker that already shows your answer in another wording ("09/01/2025" for "09/2025") is checked before asking Claude (`sameMonth`, `chooseFromList`).
- A second Claude takeover of a field filled 4 of 26 times: it's kept for required fields only.

## Staying within the limits set for each account (2026-12-20)

- Every consumer checks the account's caps before spending: Job Ops' account chain before each call (Claude readings are cached 5 minutes; ChatGPT reads its own windows), auto-apply before each application, self-heal before a round **and every 10 minutes during it** (`watch_room` in heal.sh stops `heal-agent` at 90% of the 5-hour share or 98% of the week).
- A capped account whose usage can't be read is not spent on (5-minute pause, not remembered); ChatGPT already failed closed.
- After the subscriptions say "at the limit" (429), the apply server never falls back to the paid API key. Job Ops' own paid fallback (`llmFallbackEnabled`) is off.
- Self-heal's "94% used" is a share of the account's cap (94% of a 50% cap = 47% of the plan), not the plan.
- ChatGPT windows: up to 5 hours count against the 5-hour cap, longer ones (weekly, or Go's 30-day) against the weekly cap; a ChatGPT fallback sends no model name, so the plan's own default is used after an upgrade.
- Code shared by the server and one-off scripts must not wait on an `unref()`'d timer: a script (retailor) exits mid-wait with code 13 ("unsettled top-level await").
- heal.sh hands `$io` to uid 1000 before the look run; anything it writes there afterwards as root needs `chown 1000:1000`.

- A run left to the owner becomes one they watch, and that mode lets Claude take over a stuck field: what it was held for is marked as tried first, or Claude is paid to try it again.
- Cloudflare keeps `.js` files for four hours unless the server says `private, no-cache`: after a deploy the phone's script was still the old one (2027-01-02). Check what the public address serves, not the file on the server.
- A second visit to a form cost as much Claude as the first (151 jobs measured on 2027-01-02: 10.6M tokens against 9.3M). Two causes, both fixed: every kept answer was thrown away when any saved answer was added (now only when what it rests on changed: `stillHolds`), and a field Claude set to something else than planned kept nothing (now its final value is planned next time: `settled.ts`). Keep results, not clicks: clicks break when the page changes, and only steps that set the owner's own answer are kept (`site_recipes`).
- Measure reuse per job from `ai_calls`: group by gaps in time (it has no run id) and compare the stored prompts to see what changed between two visits.
- In a web component `document.activeElement` is the outer element: typing goes to the box inside only through its `shadowRoot.activeElement` (phone script).
- SuccessFactors' privacy statement belongs to the country: choose the country first, then open and accept it. Something over a box can take the first click, so a box without the focus gets it before typing ("Retype Password" stayed empty).
- Two password boxes don't make a sign-up page: Avature (Tesco) asks for a new account's password inside its long application form. Read as a sign-up, a refused page waited for an email never sent.
- "There is an existing account" is for auto-apply to solve, not the person: "Forgot your password?", the emailed link, a new password kept for the site, then the form again (the owner's call, 2027-01-02).
- A saved answer that is a whole group ("Asian") must not pick a part of it by its words ("not Indian"): where a list asks for more than the answer says, Claude picks from everything saved.

## Tools and environment

- Python heredocs and Node template strings eat escapes (`\n`, `\b`, `\p`, `\s`): use the Edit tool for regexes, or check for `\x08` afterwards.
- `git worktree remove --force` on a worktree whose `node_modules` are junctions emptied the main tree's `node_modules` through the junction.
- `biome check --write` on a folder rewrote line endings of ~70 upstream files: format only your files.
- In Git Bash set `MSYS_NO_PATHCONV=1`, or `/api/...` arguments become Windows paths.
- Tailscale shows an idle exit as "offline": try the connection first.
- Chromium restores the last round's tabs.
- A Job Ops deploy recreates the container: one-off scripts copied into it are gone.
- Push rejected? Self-heal may have pushed: fetch and rebase, never force-push.
