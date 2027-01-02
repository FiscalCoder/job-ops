# Open items

As of 2026-12-19. Remove an item when it's done; date what you add.

## Watch

- **Claude week**: at 93% on 2026-12-19 with the reset around 2026-12-21; applying's Claude steps pause at 98% until then. After the reset, check that self-heal takes extra rounds and auto-apply sends extra applications when the week is behind pace (`room.json`, auto-apply log line "Claude's week is behind its pace").
- **First live look run**: not happened yet. Candidate: the American Express finish email. Check its trace and what self-heal made of it.
- **Top-up**: worked live on 2026-12-19 (10 tailored, applying resumed). Watch Claude use from tailoring and that failed jobs aren't retried within a day.
- **Company boards**: first daily search with the 52 Lever/Ashby/Greenhouse boards on 2026-12-19 21:00 UTC. Check how many jobs they bring and that the location filter drops the far-away ones.
- **Oracle education entries**: every save got a 400 though Submit was confirmed; since 2027-01-02 the trace keeps the site's words (`http-error` events), so read one and fix the cause.
- **Extra subscription accounts**: none signed in yet (2026-12-19). When the first Claude backup is connected, check its usage reading works on its plan (only Pro was seen) and that self-heal's `room.json` names it once the main is at its caps.

## Known gaps

- Oracle Recruiting (2027-01-02): a Submit it refuses with a list of issues is saved as unconfirmed, so release-holds can't put the job back; JPMorgan's and Honeywell's Oracle sites show a captcha and stay held.
- Old JOIN applications (from before the JOIN fix) need a run within an hour of the daily reminder email; not built.
- About 280 ready jobs scoring 70+ only have LinkedIn/Naukri/Indeed links and no company posting found; finding the employer's own posting (from the owner's connection, never the server) would unlock many.
- Self-heal open issues worth a person's look (2026-12-19): Claude's dropdown typing landing in the last text box; one-page wizards keeping an old alert across steps; sign-in walls with no account creation (IBM, Apple, Oracle).
- Three resumes with placeholder text (2026-12-18) were moved back to discovered and need re-tailoring.
- `WEEKLY_PER_WINDOW` in `claude-pace.ts` is a guess; replace it from logged readings.
- The apply server's `operate` (Claude with tools) still needs an API key path; subscription calls cover the rest.
- Retailor timer: turn it off once it reports "0 of 0".
- Hostinger leftovers (old runner, stopped containers) to remove once Oracle has run long enough.
