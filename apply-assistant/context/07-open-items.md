# Open items

As of 2026-12-19. Remove an item when it's done; date what you add.

## Watch

- **Claude week**: at 93% on 2026-12-19 with the reset around 2026-12-21; applying's Claude steps pause at 98% until then. After the reset, check that self-heal takes extra rounds and auto-apply sends extra applications when the week is behind pace (`room.json`, auto-apply log line "Claude's week is behind its pace").
- **First live look run**: not happened yet. Candidate: the American Express finish email. Check its trace and what self-heal made of it.
- **Top-up**: worked live on 2026-12-19 (10 tailored, applying resumed). Watch Claude use from tailoring and that failed jobs aren't retried within a day.
- **Company boards** (2027-01-02): 58 Greenhouse/Ashby companies added. After the first search check how many jobs came in, their scores, and how many auto-apply sends.
- **Extra subscription accounts**: none signed in yet (2026-12-19). When the first Claude backup is connected, check its usage reading works on its plan (only Pro was seen) and that self-heal's `room.json` names it once the main is at its caps.

## Known gaps

- Auto-apply is short of jobs it can finish, not of daily slots (audit 2027-01-02, 524 jobs tried): sent, of those still open: Greenhouse 81%, Workday 69%, Ashby 44%, Oracle 29% (4 of the 5 open ones tried after the 01-02 fixes went live), company sites 8%, Lever 0 of 18 (captcha), freehire 1%. On 01-02 the daily cap did bind (29 sent by 13:45 IST, 112 jobs left), catching up after a break. Next ideas: captcha jobs handed to the owner's own Chrome; Lever out of `PROVEN` in `pick.ts`.

- Oracle Recruiting (2027-01-02): a Submit it refused before the 01-02 fix is saved as unconfirmed, so release-holds can't put that job back (new ones are on hold); JPMorgan's and Honeywell's Oracle sites show a captcha and stay held.
- Uber's Oracle form (2027-01-02): its resume import leaves an education entry with "Fields to fix: 1", and the run adds its own beside it, so Submit is refused. Opening such an entry and filling it exists (`openIncomplete`), but didn't clear this one; why isn't known yet.
- SuccessFactors sign-up is filled since 2027-01-02 (name, phone, country, privacy window), tested on copies of its pages only: check the first real ones, then its long application form, which auto-apply has never reached.
- iCIMS keeps its email page shut with an invisible captcha (3 jobs, Omnicom and McAfee): held as a captcha, for the owner's phone. The phone script offers to fill it since 2027-01-02, not tried on a real one.
- Old JOIN applications (from before the JOIN fix) need a run within an hour of the daily reminder email; not built.
- About 280 ready jobs scoring 70+ only have LinkedIn/Naukri/Indeed links and no company posting found; finding the employer's own posting was tried by hand on 20 LinkedIn jobs (2027-01-02): 5 found, 2 of them already here from Indeed, 1 on a system auto-apply is good at. Not worth building. What did work: comparing the descriptions (98-100% the same on a true match).
- Self-heal open issues worth a person's look (2026-12-19): Claude's dropdown typing landing in the last text box; one-page wizards keeping an old alert across steps; sign-in walls with no account creation (IBM, Apple, Oracle).
- Three resumes with placeholder text (2026-12-18) were moved back to discovered and need re-tailoring.
- `WEEKLY_PER_WINDOW` in `claude-pace.ts` is a guess; replace it from logged readings.
- The apply server's `operate` (Claude with tools) still needs an API key path; subscription calls cover the rest.
- Retailor timer: turn it off once it reports "0 of 0".
- Hostinger leftovers (old runner, stopped containers) to remove once Oracle has run long enough.
- Phone filling (2027-01-02): Lever worked on a real posting; Ashby only on a fake form so far. Still to do: automatic phone alerts with the link and the next job, and then no longer trying Lever from the server. No Keka version: 4 open jobs (a captcha you type).
- Stuck forms wait two hours for the owner since 2027-01-02 (auto-apply README), practised on fake sites only: look at the first real ones. After the two hours the job waits in "On your phone", where the phone fills what was worked out before (05-lessons, "second visit").
- Jobs that need the owner's own Google, Microsoft, Apple or IBM sign-in (19 on 2027-01-02) start with a tap in Apply Copilot's "On your phone" list, in the phone's Firefox; the script fills a page each time the owner taps "Fill this page" (the general filler, `extension/src/phone/`). Tested on a made-up form only: look at the first real ones. It doesn't add entries (one per job and degree), a form inside a frame of another site isn't seen, and a site account the server made can't be signed in to from the phone without resetting its password.
