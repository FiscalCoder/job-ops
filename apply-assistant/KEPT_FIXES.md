# Fixes that must stay

Each line is a fix made after something failed on a real site: `what | test file | test name`.
`server/test/kept-fixes.test.ts` fails when one of these tests is gone, so a fix can't be lost while
working on something else. Changing one of these behaviours on purpose? Say so in the commit and
change its line here too. New fixes add a line.

- Two fillers never type into the same fields | extension/test/one-filler.test.ts | a field being made ready holds off a second filler
- A required location field gets Claude's try when nobody is there | extension/test/takeover-policy.test.ts | lets Claude try a location when nobody is there to fill it
- Best estimates when away, never about pay or work rights | extension/test/unattended.test.ts | sends a best estimate, but never one about pay or work rights
- A diploma the list doesn't have gets the closest choice, also a Master's (the user's rule), never a doctorate | extension/test/unattended.test.ts | takes a Master's as the closest to a diploma
- A job that stops responding is held, the next ones still run | extension/test/autopilot-stuck.test.ts | a job that stops responding is held and the next ones still run
- A run whose tab died is opened again | extension/test/keep-alive.test.ts | reopens a dead run with the same jobs, keeping how often each was started
- Claude's fixes for a refused page: only fields and choices it has | server/test/generic-site.test.ts | a page the site refused: fixes come back only for fields and choices it has, without invented claims
- Cookie banner over the form: refused, never accepted | extension/e2e/generic.e2e.mjs | the cookie banner over the form refused, never accepted
- A skill Workday picks itself isn't clicked off again | extension/e2e/workday.e2e.mjs | a skill Workday picks by itself is never clicked off again
- A question that appears after an answer is filled before Next | extension/e2e/unattended.e2e.mjs | a question that appears late is answered before going on
- A refused page is repaired from what Claude says, and goes on | extension/e2e/unattended.e2e.mjs | a page the site refuses: Claude says which field and value, the filler sets it, and it goes on
- Submit is clicked once, whatever the site answers | extension/e2e/unattended.e2e.mjs | a refused Submit isn't clicked again
- No confirmation: reported, never sent twice | extension/e2e/unattended.e2e.mjs | no confirmation: Submit clicked once, never again, and reported unconfirmed
- A school the list doesn't have becomes Other; Enter never sends the form | extension/e2e/unattended.e2e.mjs | a school the list doesn't have: Other; Enter never sends the form; an optional list it can't fill is left empty
- Workday sign-up, emailed link and code | extension/e2e/unattended.e2e.mjs | Workday: opens the emailed link, enters the emailed code
- A page Chrome never calls loaded is still filled | extension/e2e/unattended.e2e.mjs | a page Chrome never calls loaded is still filled and sent
- A Workday page that never answers doesn't leave the run waiting in silence | extension/test/workday-step-hang.test.ts | gives up on a page that never answers while it navigates
- A sign-in page replaced while it's being answered is looked at again, not held | extension/test/wall-detached.test.ts | looks at the new page instead of giving up
- Sanctions questions are answered from your saved country and citizenship | server/test/plan-planner.test.ts | sanctions: none applies to someone whose country and citizenship aren't named
- A country named in a work-rights question comes before the job's own country | server/test/plan-personal-facts.test.ts | a country the question names comes before the job's own
- A question asking for a written answer never gets a short saved fact (a word inside another word, a product's name) | server/test/plan-personal-facts.test.ts | no saved fact is pasted into
- One ticked box answers a required "select all that apply" | extension/test/required-checkboxes.test.ts | one ticked box answers a required
- A written answer with claims nothing backs is written again without them | server/test/claude-answerer.test.ts | writes a draft again without the claims nothing backs
- A guessed asylum or refugee status is never sent | extension/test/unattended.test.ts | an asylum claim under a neutral question
- A written answer is reused when the same question is on the company's own page | server/test/claude-answerer.test.ts | reuses a written answer for the same question on another page
- A form isn't sent with a written question blank because Claude's limit ran out | extension/test/unattended.test.ts | an optional written question nobody got to
- "If yes, will you need a visa petition?" is answered as a visa question | server/test/plan-personal-facts.test.ts | will you need us to petition for a visa
- A list's picked chip is read, and words only typed into a list are no pick | extension/test/generic-driver.test.ts | a list that takes several picks shows them
- The box confirming a new account is ticked | extension/test/unattended.test.ts | agrees to terms only
- A held job goes back once its cause is fixed, never one that may have been sent | server/test/release-holds.test.ts | puts a job back once what held it is fixed
- An application that's running is finished past the day's Claude limit | server/test/claude-subscription.test.ts | still finishes the application that's running
- The report reads with pages of work notes saved, and hides them | server/test/self-heal.test.ts | reads with pages of work notes saved
- Self-heal sees what happened during a slow field and the page as it was then | server/test/self-heal.test.ts | a slow field comes with what happened during it
- A tab that isn't in front is kept drawn, so a click in it doesn't wait forever | extension/test/run-tab.test.ts | a tab that isn't in front is kept drawn
- Self-heal can search every recording and run things in a sealed lab | server/test/self-heal.test.ts | is the only place Claude can run something
- When the page after Submit is not the form and not a confirmation, a fallback before the unchanged hold looks for an empty captcha answer in any frame and, if it finds one, holds with "a captcha on the page isn't solved". | extension/test/challenge-after-submit.test.ts | is seen by its empty answer, also outside a form; not once it's answered, nor on a page without one
- When the page after Submit is not the form and not a confirmation, a fallback before the unchanged hold looks for an empty captcha answer in any frame and, if it finds one, holds with "a captcha on the page isn't solved". | extension/test/challenge-after-submit.test.ts | is found in any frame, and a frame that doesn't answer doesn't stop the look
- Self-heal works on what costs the most applications, six rounds a day | server/test/self-heal.test.ts | at most six rounds in 24 hours; past the third only with Claude to spare
- Self-heal's issues stay listed until settled | server/test/self-heal.test.ts | an issue stays listed after the report's days, with every application it cost
- problems()` now skips a required empty field when its `<form>` has nothing filled in it, doesn't hold the button that sends the page, and fields outside it are filled. Every other required-field check works as before. | extension/test/required-other-form.test.ts | a required field in an untouched form of its own (a newsletter sign-up) isn't the application's
- problems()` now skips a required empty field when its `<form>` has nothing filled in it, doesn't hold the button that sends the page, and fields outside it are filled. Every other required-field check works as before. | extension/test/required-other-form.test.ts | the application's own required fields still count, and a form with nothing filled anywhere too
- When the chosen button sits outside a shown dialog that is `aria-modal`, a native modal dialog, or a dialog whose page behind is marked `aria-hidden`/`inert` (dialogs about cookies don't count, since those are cleared just before the click), and a hit-test at the button's centre doesn't reach it, no | extension/test/onward-behind-dialog.test.ts | a sign-in dialog over the job's page: its Apply behind isn't the page's Submit
- When the chosen button sits outside a shown dialog that is `aria-modal`, a native modal dialog, or a dialog whose page behind is marked `aria-hidden`/`inert` (dialogs about cookies don't count, since those are cleared just before the click), and a hit-test at the button's centre doesn't reach it, no | extension/test/onward-behind-dialog.test.ts | a modal dialog still busy (an upload being read): the Apply now behind it isn't clicked
- When the chosen button sits outside a shown dialog that is `aria-modal`, a native modal dialog, or a dialog whose page behind is marked `aria-hidden`/`inert` (dialogs about cookies don't count, since those are cleared just before the click), and a hit-test at the button's centre doesn't reach it, no | extension/test/onward-behind-dialog.test.ts | a form inside the dialog is sent by its own Submit, as before
- When the chosen button sits outside a shown dialog that is `aria-modal`, a native modal dialog, or a dialog whose page behind is marked `aria-hidden`/`inert` (dialogs about cookies don't count, since those are cleared just before the click), and a hit-test at the button's centre doesn't reach it, no | extension/test/onward-behind-dialog.test.ts | a cookie banner, a closed dialog or no dialog at all change nothing
- When the chosen button sits outside a shown dialog that is `aria-modal`, a native modal dialog, or a dialog whose page behind is marked `aria-hidden`/`inert` (dialogs about cookies don't count, since those are cleared just before the click), and a hit-test at the button's centre doesn't reach it, no | extension/test/onward-behind-dialog.test.ts | a phone field's country list left open beside the form: its Submit, which a click still reaches, is kept
