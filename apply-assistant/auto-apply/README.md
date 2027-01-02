# Auto-apply

The server applies to your best jobs by itself, with the same extension and the same full-auto link
you use in Chrome. It's off until you switch it on: Job Ops, Settings, Automatic runs, **Apply to jobs
by itself**. Switched off, the application being filled is finished and no new one starts.

Every ten minutes from 9:00 to 22:00 in India, one round (`auto-apply.sh`, `apply.ts`):

1. Nothing starts without your switch, a way out that isn't this server's own address, and room in the
   Claude plan. The jobs stay in the queue and the next round looks again.
2. **Pick** (`pick.ts`): the best score first, from 70 up, one a month at a big employer (Google, Meta, Amazon, Apple, Netflix, Microsoft, Nvidia; yours by hand count
   too) and any number elsewhere, the limits in the company list, 10 points extra for Greenhouse, Ashby, Lever and Workday,
   10 less for a site whose last three tries ended at a captcha (until one gets through, or a week), never one that has an outcome already, never LinkedIn, Naukri or Indeed.
   Until 19 December the day's first five tries go to companies' own sites it hasn't met yet.
3. A fresh browser opens the job, fills it and submits it once. What can't be settled is held, with why.
4. The outcome goes into `state/log.jsonl`; after 22:00 your phone gets the day's list.

**A stuck form waits for you** (`hand-over.ts`; which ones: the extension's `unattended/hand-over.ts`): an
empty answer, a refused page or no Next button, with nothing sent. Its browser stays open for two hours,
your phone gets a link to its screen (over Tailscale, ports 6091 and 6092, a password in the link), and the
next round starts beside it with a copy of the browser's profile. You put the field right and go on; the
pages after it are filled, and Submit is yours. At most two wait. Never a captcha or a sign-in: this
browser isn't trusted with the first and hasn't got your accounts for the second. What you finish this way
isn't counted in the day's 15.

Before picking, a Workday email "A Task Awaits You: Complete Questionnaire" that Job Ops matched to a
job is done (`tasks.ts`): it signs in to that company's Candidate Home with the account the
application made, answers each To Do task as forms are answered, and submits it. A required question
without an answer leaves that task to you; your phone hears either way. Two tries per email at most.

Self-heal's look run (`LOOK_JOB=<job> LOOK_LINK=<emailed link> auto-apply.sh`) waits for the round
going on, then opens that link in the extension (`sidepanel.html?look=`): every step is filled and
recorded, the final Submit is never clicked, and the job's outcome is left as it was.

| Limit | |
|---|---|
| Sent in a day | 15; held or closed ones don't count, the next job starts at once |
| Tried in a day | 100, only for a day where nothing gets through |
| Three in a row stuck on one system (Greenhouse, Workday…) | that system rests until tomorrow |
| Three in a row without a confirmation | nothing more today |
| Cut off by the connection | not held: tried again, three times at most |

**The way out** (`docker-compose.yml`): the browser lives in the network of `auto-apply-exit`, which only
lets traffic out through Tailscale (a home connection) and to Job Ops and the application server next
door. When that connection is down there's no internet at all, never this server's address.

**Updates**: a change to the extension builds a new browser (`deploy-auto-apply.yml`), tries it on fake
sites (`practice.mjs`) and only then uses it. Deploys wait for an application that's being filled.

- While Claude's week is behind its pace, more than 15 go out that day: one more per 2 points behind, at most 30 (`moreToday`, pick.ts). When ready runs dry before that, Job Ops tailors the 10 best waiting jobs it can open (`POST /api/automation/top-up`).
- Now: `sudo systemctl start auto-apply`. Twenty more, at any hour, without a break: `sudo systemd-run --unit=auto-apply-extra --collect --setenv=SEND=20 /opt/auto-apply/auto-apply.sh` (stops by itself after two hours). Log: `journalctl -u auto-apply`.
- Stop from the server: `sudo touch /opt/auto-apply/pause`; `sudo rm` it after.
- No password is kept: each round gets a login for a little over three hours (`token.ts`).
- The browser runs without Chromium's own sandbox (the container has no rights and no files but its own folder).
