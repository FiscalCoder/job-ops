# Self-heal log

What self-heal changed, newest last. How it works: `self-heal/README.md`.

## 2026-12-14
- Problem: died: The run went silent after: send
- Cause: after Save and Continue, the Workday step was read with no time limit, so a page that never answered left the run waiting
- Fix: that read now gives up like the other page reads, and the run goes on or is held with a reason
- Files: `apply-assistant/extension/src/fill/workday-driver.ts`, `apply-assistant/extension/test/workday-step-hang.test.ts`
- Note: first trial round; checked and added by hand

## 2026-12-14
- Problem: unconfirmed: No confirmation after Submit
- Cause: On one site, Submit was refused with a 403 and the site showed a security-check page whose answer box was still empty, but the run reported it only as "No confirmation after Submit"; the two Lever failures are still open because nothing recorded shows what their pages did.
- Fix: When the page after Submit is not the form and not a confirmation, a fallback before the unchanged hold looks for an empty captcha answer in any frame and, if it finds one, holds with "a captcha on the page isn't solved".
- Files: `apply-assistant/extension/src/fill/challenge.ts`, `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/test/challenge-after-submit.test.ts`

## 2026-12-14
- Problem: held: The page says: Required and still empty: Enter your email
- Cause: The required-and-empty check in `trusted.ts` `problems()` scans the whole page, so the footer's newsletter email box ("Enter your email") was reported as a problem on every step of both jobs, although the application form was fully filled. Claude's one repair per page refilled the right email and th
- Fix: problems()` now skips a required empty field when its `<form>` has nothing filled in it, doesn't hold the button that sends the page, and fields outside it are filled. Every other required-field check works as before.
- Files: `apply-assistant/extension/src/fill/trusted.ts`, `apply-assistant/extension/test/required-other-form.test.ts`

## 2026-12-15
- Problem: unconfirmed: No confirmation after Submit
- Cause: When an open dialog (a sign-in pop-up, or a resume upload still running) covers the page, `readOnward` still picks a Submit/Apply button on the page behind it, so the click lands on the overlay, nothing is sent, and the run waits 60 s and reports "No confirmation"; in two of the three jobs the dialo
- Fix: When the chosen button sits outside a shown dialog that is `aria-modal`, a native modal dialog, or a dialog whose page behind is marked `aria-hidden`/`inert` (dialogs about cookies don't count, since those are cleared just before the click), and a hit-test at the button's centre doesn't reach it, no
- Files: `apply-assistant/extension/src/unattended/page-parts.ts`, `apply-assistant/extension/test/onward-behind-dialog.test.ts`

## 2026-12-16
- Problem: unconfirmed: No confirmation after Submit
- Cause: The page had an image captcha whose box has no `required`, name or linked label, only a placeholder next to `<img alt="CAPTCHA">`, and nothing in the run checks for that kind. `captchaShowing` only knows captcha iframes, and `problems()` misses the box, so Submit was clicked. The site then showed "c
- Fix: When the existing captcha check finds nothing, the run now looks in every frame for a shown, empty text box that is worded as a captcha ("captcha", "image text", "characters in the image") or sits alone within four levels of an image whose alt, src, id or class says captcha. If it finds one, it hold
- Files: `apply-assistant/extension/src/fill/challenge.ts`, `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/test/image-captcha.test.ts`

## 2026-12-16
- Problem: held: No Next or Submit button found
- Cause: The button finder only knows Submit/Next/Continue/Apply/Apply now wordings, so a filled form whose own send button reads "Apply for this position" (an …ded … form; the run saw it under that name in the form's frame on the way in) returned no button and was held after 10 tries; the other three holds 
- Fix: When no Next or Submit is found, `readOnward` now takes the first shown button worded "Apply for/to this (or the) job/position/role/opening/vacancy" that comes after a field already filled on the page. It's sent as a Submit, so the problem check, the saved "sending" state, the click-once rule and th
- Files: `apply-assistant/extension/src/unattended/page-parts.ts`, `apply-assistant/extension/test/onward-apply-wording.test.ts`

## 2026-12-17
- Problem: held: Claude: The page says "…" and suggests the <employer> main page, so the posting has been removed.
- Cause: The posting had been taken down, and its hosted … page said "Position Not found..." with a link to the company's main page. The code's closed wording doesn't include "position not found", so Claude was asked, and a Claude "closed" verdict is held for a person instead of expired.
- Fix: When the existing closed wording finds nothing, the reader now also looks for "position/posting/opening/vacancy/requisition not found" (or "could not be found") in the title, headings or start of the page. Such a page then expires on its own words, with no Claude call and no hold.
- Files: `apply-assistant/extension/src/autopilot/nav-page.ts`, `apply-assistant/extension/test/nav-position-not-found.test.ts`

## 2026-12-17
- Problem: held: Claude: Page says "…" and suggests the <employer> main page; the posting has been removed.
- Cause: The page reader takes "the posting is closed" only from the main page, but here the company's page …s the hosted … widget in a frame, and only that frame said "Position Not found...". So the code saw nothing, Claude was asked, and Claude's "closed" verdict is held rather than expired; the previous f
- Fix: When the main page has no closed wording and nothing in any frame looks like Apply, the first frame that says the posting is closed now gives the page's closed reason ("The page says …"). The job then expires on the page's own words, with no Claude call and no hold.
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-closed-in-frame.test.ts`

## 2026-12-17
- Problem: held: No Next or Submit button found
- Cause: For Greenhouse jobs the navigator only checks that the posting is open and never …s, so a company page that keeps its …ded form in a closed "Application" tab (or loads it with its Apply button) went to the run with the form hidden: only the resume was planned, no Submit was on show, and it held (job
- Fix: When a Greenhouse posting's page, as linked (not a page it redirected to, not a sign-in, not closed), shows no form but has an Apply button, the navigator …s that Apply once before handing over to the run; in every other case it hands over as before.
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/src/autopilot/runner.ts`, `apply-assistant/extension/test/nav-apply-before-run.test.ts`

## 2026-12-18
- Problem: held: "…" needs you: Claude couldn't set it: Stopped after # turns
- Cause: When Claude's element tool "types" into a dropdown, Chrome puts the text into the last text box that had the caret (the School box on the problem page, the address field on the other site), so the dropdown stays empty, the tool reports success, and Claude uses up its 4 turns undoing the damage.
- Fix: On a dropdown, Claude's `type` now chooses the best-matching option and reports what it chose, or gives the dropdown's choices when nothing matches; it no longer sends keystrokes there, and other elements work as before.
- Files: `apply-assistant/extension/src/fill/operate.ts`, `apply-assistant/extension/test/operate-native-select.test.ts`

## 2026-12-18
- Problem: held: "…" needs you: Claude couldn't set it: Initials depend on the candidate's private name, which isn't in the saved answers. I didn't invent them and left th
- Cause: A required "Applicant Initial:" text box matched no planner rule, so it went to Claude, which never sees the candidate's name (identity answers are sent as "(saved, private)" and the prompt says to answer "unknown" for names). Claude declined both when planning and twice on the page, the field staye
- Fix: Labels like "Applicant Initial:", "Applicant's Initials", "Your initials", "Initials *" or "Please type your initials" on a text field are now planned as a signature by initials, filled with the first letters of the saved first and last name (or of the saved legal name's words); with no saved name i
- Files: `apply-assistant/server/src/plan/classify.ts`, `apply-assistant/server/src/plan/planner.ts`, `apply-assistant/server/test/plan-initials.test.ts`

## 2026-12-19
- Problem: held: <employer>.<employer>.com wants a sign-in and shows no way to make an account
- Cause: The navigator holds when a sign-in shows no sign-up link the code recognises, but it saves no page, so it's still unknown whether these sites have such a link (worded differently, or inside another site's frame) or really have none. I reproduced the first case on my own page, but the recordings can'
- Fix: When the navigator holds on a sign-in it couldn't pass, it now saves a snapshot named "sign-in held: <reason>" before letting go of the tab. The snapshot is the HTML of the frame with the password box (or of the page itself if no frame has one) plus a screenshot, with time limits so a frame that doe
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-held-signin-page.test.ts`

## 2026-12-20
- Problem: held: "…" needs you: Claude couldn't set it: Current company already shows <history.employer_addresses>, the first saved employer. I left it unchanged.
- Cause: Uploading the résumé made the site fill the form from it and redraw the phone country box with a new id and random name, so the planned step pointed at nothing. Claude's takeover then had no field to work, read the focused Current company box instead, changed nothing, and the run was held.
- Fix: When Claude's takeover fails and the field is no longer on the page, the failure says so, and the run re-reads and re-plans the page once, without Claude, as it already does when a normal fill finds its field gone.
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/src/fill/operate.ts`, `apply-assistant/extension/test/operate-redrawn.test.ts`

## 2026-12-20
- Problem: held: "…" can't be clicked: the form isn't complete
- Cause: When a field is redrawn with a new id, the page is re-planned from the plain reader only, which throws away the fields that only Claude's careful read had found. Here that was an unlabeled Yes/No text-message consent made of styled boxes, so it was never answered and the site kept Apply disabled. Th
- Fix: When a page is re-planned without Claude on the same page, the fields Claude's read added that are still on the page are put back at the end of the plan. A trace event records each time this happens. Nothing changes when the page itself changes, when the field is gone, or when the plain plan already
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/test/claude-found-kept.test.ts`

## 2026-12-21
- Problem: held: The page says: Apply - Senior Software Engineer - Backend Leaning FullStack
- Cause: The site's framework keeps a 1px hidden alert box that holds the new page's title (or its address) after it navigates, and `problems()` in `trusted.ts` counted any visible alert text as an error, so the filled form was held at review; three held jobs on two sites show exactly the title or the addres
- Fix: Before alert texts are counted as problems, any that are a navigation announcement (inside the Next.js or Gatsby announcer element, or equal to the page title, its first heading or its address, also after "Navigated to") are skipped; nothing existing was changed or removed.
- Files: `apply-assistant/extension/src/fill/trusted.ts`, `apply-assistant/extension/test/route-announcer-problems.test.ts`

## 2026-12-21
- Problem: held: The page says: Error: The field Notice Period (Days required to <employer>) is required and must have a value.
- Cause: The planner wrote the saved "0 days" as "Immediate" because its "asks in days" check can't match a bracketed "(Days …)" label, and the site's digits-only box dropped "Immediate" to empty, so all three runs got stuck on that field. Still open: the "0" Claude typed in the end was shown but refused whe
- Fix: Notice-period questions whose label has "(days" or "days)" now get the bare number of days ("0", "30") instead of "Immediate" or "30 days"; everything else is unchanged.
- Files: `apply-assistant/server/src/plan/bank-format.ts`, `apply-assistant/server/test/plan-days-parenthesis.test.ts`

## 2026-12-21
- Problem: held: The page says: Required and still empty: Month
- Cause: The server only plans Workday dates that are part of work history or education, so a required questionnaire date ("When are you available to start?", Month/Day/Year spin buttons) was hidden and never filled, and the page refused to continue. The driver also could only type month and year, so a full 
- Fix: Required Workday dates outside history are now planned (start dates come from the saved earliest start date), and the driver types full dates into the Month, Day and Year spin buttons by name, falling back to month and year when there is no day box.
- Files: `apply-assistant/extension/src/fill/workday-driver.ts`, `apply-assistant/extension/test/workday-full-date.test.ts`, `apply-assistant/server/src/plan/workday-schema.ts`, `apply-assistant/server/test/plan-workday.test.ts`

## 2026-12-22
- Problem: held: The page says: Profile successfully imported.The Country field is required. The Degree field is required. The Full Name field is required.
- Cause: The portal writes what the resume import found into a screen-reader-only alert box (clipped to 1px, outside the form) and never clears it, and `problems()` counts any alert box that passes the browser's visibility check, which this one does. So the stale notice counted as the page refusing, either o
- Fix: In `extension/src/fill/trusted.ts`, `problems()` now remembers, per page, the text of alert boxes that are clipped to 1px or less. When such a box still says exactly what it said at an earlier read, that text is skipped; a first reading, or anything new it says, still counts. The new test is `extens
- Files: `apply-assistant/extension/src/fill/trusted.ts`, `apply-assistant/extension/test/hidden-announcement-problems.test.ts`

## 2026-12-22
- Problem: held: The page says: The Full Name field is required.
- Cause: The run read the page's errors right after typing the e-signature name, before the site's delayed check removed its earlier "Full Name is required" message. That outdated message was kept through Claude's repair and became the reason to hold, though the page was already fine.
- Fix: When the review read finds problems, the run waits 1 s, reads again, and keeps only those still shown. The second read still counts new screen-reader messages, and it keeps every problem if it can't read the page.
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/src/fill/trusted.ts`, `apply-assistant/extension/test/late-check-problems.test.ts`

## 2026-12-22
- Problem: held: "…" needs you: Claude couldn't set it: Stopped after # turns
- Cause: The site draws its cookie wall inside an open shadow root, and `refuseCookies()` only searched the page itself, so the wall stayed up and its overlay took every click and keystroke meant for the Email box. Claude's own click on "Reject Cookies" was then refused as a Submit button. The third job (Sal
- Fix: When the plain search finds no refuse button, `refuseCookies()` also searches open shadow roots (nested too) and follows the button up through the component to check it is a fixed cookie banner; banners on the page itself are handled as before, and nothing is ever accepted.
- Files: `apply-assistant/extension/src/fill/cookie-banner.ts`, `apply-assistant/extension/test/cookie-banner-shadow.test.ts`

## 2026-12-22
- Problem: held: Next didn't move the page on
- Cause: The site's cookie banner lay over Next, and its refuse button says "Opt Out", which the banner-closing code doesn't recognise, so the banner stayed up. Puppeteer's click goes to a point on the screen without checking what's there, so it landed on the banner and the page never moved.
- Fix: When no Reject/Decline-style button is found, `refuseCookies()` now also clicks an "Opt out" button, or a button classed as the decline one, inside a fixed cookie banner, and never one worded like accepting.
- Files: `apply-assistant/extension/src/fill/cookie-banner.ts`, `apply-assistant/extension/test/cookie-banner-opt-out.test.ts`

## 2026-12-22
- Problem: held: The page says: Required and still empty: Password
- Cause: The page reader planned the "Already registered?" sign-in form's Email box as an application field. Once filled, that form counted as part of the application, so the review held the job on its empty Password; on other hosts the same box wouldn't take a value and Claude gave up after several tries. T
- Fix: In `readGenericPage`, a field inside a sign-in form that sits beside the application's own fields is no longer planned. The review's existing rule for untouched separate forms then leaves that form's Password alone, and the run goes on with the upload's Continue.
- Files: `apply-assistant/extension/src/fill/generic-page.ts`, `apply-assistant/extension/test/signin-beside-application.test.ts`

## 2026-12-22
- Problem: held: The page says: Required and still empty: Given Name(s)
- Cause: This site marks its name, address and phone boxes `one-time-code` only to block the browser's autofill. The page reader skips every box marked that way, so the required Given Name(s) and Family Name that appear after Country is picked were never read or filled, and the page refused to continue.
- Fix: In `readGenericPage`, a `one-time-code` box whose label names a detail and has no code, passcode, PIN, OTP, token or verification words is read like any other field. Password boxes and one-character digit boxes are still skipped.
- Files: `apply-assistant/extension/src/fill/generic-page.ts`, `apply-assistant/extension/test/autofill-off-code-boxes.test.ts`

## 2026-12-22
- Problem: held: Claude: Page says "…" (the page you are looking for does not exist); the posting is not found.
- Cause: The page-reading check (`extension/src/autopilot/nav-page.ts`) only knows … closed-posting wording, so a Workday site opened in Spanish that said its page doesn't exist went to Claude, whose "closed" verdict is held, not expired. One thing I can't check without internet is whether the posting was re
- Fix: A new set of closed-posting phrases in other languages (`CLOSED_ELSEWHERE` in `nav-page.ts`) is tried only when the … wording and the "Position not found" fallback both find nothing, and only near the top of the page like the others; such a page now counts as the page's own words, so the job expires
- Files: `apply-assistant/extension/src/autopilot/nav-page.ts`, `apply-assistant/extension/test/nav-closed-other-language.test.ts`

## 2026-12-22
- Problem: held: The page says: Required and still empty: Local Given Name(s)
- Cause: The Workday planner always hides the Local Given/Family Name fields as optional extras, even when the site marks them required. So this required field got no answer, Claude's repair step couldn't see it, and the page refused it.
- Fix: A required Local Given Name(s) or Local Family Name text field is now planned and filled from the person's own given or family name. Optional Local names, the middle name and the other extras are still left alone.
- Files: `apply-assistant/server/src/plan/workday-schema.ts`, `apply-assistant/server/test/plan-workday.test.ts`

## 2026-12-22
- Problem: held: "…" needs you: No 'agree' choice found
- Cause: The Workday reader opens each dropdown once to read its choices and gives up after 5 s, with no retry, unlike filling. On this questionnaire the lists didn't show in time, so the consent had no choice to agree with and the run was held. Why the lists didn't open at read time but did on the first cli
- Fix: After the first pass, `readPage` reads each dropdown that came back empty once more, re-opening it as filling does, so the planner gets the real choices.
- Files: `apply-assistant/extension/src/fill/workday-driver.ts`, `apply-assistant/extension/test/workday-read-empty-list.test.ts`

## 2026-12-22
- Problem: unconfirmed: The code the site emailed didn't arrive
- Cause: On a form embedded from another site, the emailed code was found and typed and its Submit clicked, but the page stayed exactly as it was, with no request and no message. It is still open whether the typing didn't land or the click was lost (for example under a banner on the company's page), because 
- Fix: Just before a hold that comes after Submit, while a code page still shows, the controller writes a `code-page` trace event. It gives how many boxes are typed in out of the total, the button and whether it is greyed out, and what a click on it reaches inside the form and on the page around it, never 
- Files: `apply-assistant/extension/src/fill/code-page.ts`, `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/test/code-page-trace.test.ts`

## 2026-12-22
- Problem: held: Claude: The only Apply now link already failed. It changed nothing and returned to this posting page. The only other link goes to the <employer> list.
- Cause: The navigator remembers tried buttons by their words on every page. After the employer page's "Apply now" opened the posting page, the posting's own "Apply now" counted as tried, so Claude was asked and called it stuck because "Apply now" had already failed.
- Fix: When Claude is stuck and the page has an Apply button whose words were only clicked on other pages, plain code clicks it once on this page; otherwise the job is held as before.
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-same-words-new-page.test.ts`

## 2026-12-22
- Problem: held: The page says: This field is required
- Cause: The site keeps "This field is required" in a screen-reader-only alert box (class `screenReaderVisibility`) whenever the upload step is open, while the visible copy stays hidden, so the run counted words no person could see as an error and held before clicking Continue. The 22 December fix only spots
- Fix: In `problems()`, an alert box that isn't clipped to one pixel but sits inside an element whose class names it as screen-reader text is now treated as screen-reader-only. Its first reading still counts, and only the same words read again are skipped.
- Files: `apply-assistant/extension/src/fill/trusted.ts`, `apply-assistant/extension/test/screen-reader-class-problems.test.ts`

## 2026-12-22
- Problem: held: Claude: Apply page shows only a loading spinner; text is a generic open-application page, not this job's form. Wait and re-check.
- Cause: The "Apply now" button changed the page's address by script, without a real page load, so the browser never reported the tab as loading. The autopilot read the new page after its fixed 1.5 s wait, while the site was still showing its loading spinner. Claude said "stuck… wait and re-check", and the c
- Fix: When Claude is stuck and the page has no Apply button, the navigator reads the page again every 2.5 s, for up to 10 s, at most once per page and for at most 3 pages per job. If the page changed, it goes on from the new page without using up one of its clicks. If it didn't change, the job is held exa
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-still-drawing.test.ts`

## 2026-12-22
- Problem: held: "…" needs you: Claude couldn't set it: This is the login field for existing <employer>. The saved answers have no username or email, so I left it empty.
- Cause: The run held because the page's login box for existing users was planned as an application field; the 12-22 reader fix (which this run predates) skips such a box when it sits in its own form, and does so on this platform's page. What stays open is why this page still reported the login box as requir
- Fix: The run's trace now writes a `page-loaded` event ("Page loaded anew: <address without query>; what was typed or attached before is gone") whenever the page loads a new document, so a reload can be told apart from a history-only change; nothing about filling changes.
- Files: `apply-assistant/extension/src/fill/run-trace.ts`, `apply-assistant/extension/test/run-trace-page-loaded.test.ts`

## 2026-12-23
- Problem: held: Claude: Apply By date was # December #, already past (today is # December #), and no Apply button appears on the page.
- Cause: The posting's page showed only "Apply By 18 December 2026" (and "Apply By 11 December 2026" on the other job), with no Apply button. The extension's page reader doesn't treat a past deadline as closed, so it asked Claude. Claude correctly said "closed", but the runner only expires a job on the page'
- Fix: Only when no closed wording is found anywhere and no frame has anything like Apply, `readFrames` now looks for a stated deadline ("Apply by/before", "Closing date", "Applications close", "Application deadline" and similar, with a written, ISO or numeric date). If every deadline found is at least two
- Files: `apply-assistant/extension/src/autopilot/nav-page.ts`, `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-deadline-past.test.ts`

## 2026-12-23
- Problem: held: Claude: Page is still loading (spinner over faded job description). No Apply button or form is available yet; only footer and navigation links.
- Cause: The page was read about 1.5 s after a script-driven move to the job page, while it still showed a spinner over the faded description, so Claude said "stuck" and the job was held at once. The 10 s recheck added on 22 Dec compares a fingerprint built from the length and first 200 characters of the tex
- Fix: In `changedAfter` (`extension/src/autopilot/navigator.ts`), when the fingerprint is unchanged but the reread page now has an Apply button, a form, a sign-in or a closed notice, it counts as changed, so the navigator reads the page again and goes on instead of holding.
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-still-drawing-apply-late.test.ts`

## 2026-12-23
- Problem: held: Claude: Page is blank with no job text or Apply button. The only link goes to the general <employer> home, so it may not have loaded.
- Cause: The job's page was read 1.5 s after it loaded and held as soon as Claude was stuck, while it showed only a home link; the same early read held 5 jobs on 4 sites. Since this failure, a 10-second re-read fallback has shipped, but nothing saved the held page, so it's still open whether this site was ju
- Fix: When the navigator holds a job because Claude is stuck, it now saves the page's HTML and a screenshot ("Claude stuck: …") before letting the tab go, waiting at most 20 s for it. Nothing about navigating or holding changes.
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-stuck-keeps-page.test.ts`

## 2026-12-23
- Problem: held: <employer>.successfactors.eu wants a sign-in and shows no way to make an account
- Cause: The site's sign-in page also held a hidden registration screen, but no control to switch to it matched what `readWall` reads as a sign-up (a button or link worded exactly like "Create an account", "Sign up" or "Register"), so it held at once. Still open: which of these it was (other wording, an elem
- Fix: When a sign-in holds with "shows no way to make an account", the navigator now adds one trace event, after the snapshot, listing every frame's elements worded like a way to make an account. For each one it gives the tag, the words, whether it has a link address, its role, a screen-switch attribute, 
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/src/unattended/page-parts.ts`, `apply-assistant/extension/test/nav-held-signup-hints.test.ts`

## 2026-12-23
- Problem: held: The link is broken (# Page not found)
- Cause: The job was held because the tab's title read "404 Page not found" 1.5 s after loading. That check runs before the page is read and saves nothing, so whether the posting was removed, the page was still drawing, or the link redirected can't be told from the recordings, and that stays open until the n
- Fix: When a link is held as broken by its title alone, the navigator first records one event (where the tab ended, the job's link, whether it redirected, the title, the page's text) and a snapshot of the page and screenshot, then holds exactly as before.
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-broken-title-trace.test.ts`

## 2026-12-23
- Problem: held: Claude: A page with its screenshot and outline is needed
- Cause: The extension's history line for a click on a link worded as its own full address, plus where it led, was 311 characters, over the 300 the server allows per line. The server refused the whole request as "A page with its screenshot and outline is needed" before asking Claude, so the job was held on t
- Fix: When the request is refused, the server cuts each history line to 300 characters, keeps the last 12, and checks again; anything else wrong (no screenshot, for example) is still refused with the same message.
- Files: `apply-assistant/server/src/claude/navigate.ts`, `apply-assistant/server/src/http/navigate-routes.ts`, `apply-assistant/server/test/navigate-long-history.test.ts`

## 2026-12-23
- Problem: held: Something went wrong: The posting took too long to load
- Cause: The posting's tab hadn't shown a usable page 30 s after opening, so the run held the job. The reason can't be known yet, because nothing records the link or the tab's state at that moment. In the lab a server answering after 30 s, a page sending you on to a slow server, and a download (Chrome closes
- Fix: The "took too long to load" error now carries what the tab showed: closed or not, its status, address, the address it was on its way to, the address on screen, and title. The runner writes this, with the link, as an `error` trace event before the job is held.
- Files: `apply-assistant/extension/src/autopilot/runner.ts`, `apply-assistant/extension/src/fill/run-tab.ts`, `apply-assistant/extension/test/open-form-stuck-trace.test.ts`

## 2026-12-23
- Problem: held: "…" needs you: Your saved answer "…" doesn't answer this yes/no question
- Cause: The citizenship rule only answers when the question names a country, so "Are you a Citizen of the country you are applying to?" went to Claude, which returned the saved citizenship (a country name) instead of Yes/No. The planner then marked it as needing you, and the unattended gate, which never let
- Fix: citizenOf` takes the job's country and uses it when the question names no country but refers to the job's (applying to/for, the job is based/located in). It answers Yes when that is your citizenship, No when you may not work there, and otherwise leaves it for you as before.
- Files: `apply-assistant/server/src/plan/planner.ts`, `apply-assistant/server/test/plan-citizen-of-job-country.test.ts`

## 2026-12-23
- Problem: held: "…" needs you: Claude couldn't set it: The field already shows a <misc.heard_about> chip, so I'm finishing.
- Cause: The site's list writes the answer with a small l instead of a capital I ("Linkedln" for "…"), and both the option matcher and the check after filling require the same letters. So the pick step found nothing, and when Claude clicked the right option, the field showing "Linkedln" was counted as a fail
- Fix: options.ts` gets a check that treats a capital I and a small l as the same letter, whole wording only; a small i never matches an l. It is the last fallback in `bestOption` and `bestOptionAmong`, and the last alternative in `selectionMatches`, which the field's read-back uses. The new test is `exten
- Files: `apply-assistant/extension/src/fill/options.ts`, `apply-assistant/extension/test/lookalike-letters.test.ts`

## 2026-12-23
- Problem: unconfirmed: The site refused the page: Required and still empty: Security code
- Cause: After Submit, the code check reads only the page and its first five direct frames, but this form sat in a frame it didn't read (after other frames, inside another frame, or under a company page with its own sign-in box). Greenhouse's emailed code was never entered and the run held on the empty Secur
- Fix: When the check after a click finds nothing and the form is in a frame, the same check runs again starting at that frame (`passInForm` with `fromFrame` in `controller.ts` and `code-page.ts`). It can only enter an emailed code, and it records a `code-frame` event saying where the frame sat.
- Files: `apply-assistant/extension/src/fill/code-page.ts`, `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/test/code-in-form-frame.test.ts`

## 2026-12-23
- Problem: held: The page says: Please enter all required fields:Please enter all required fields:Please Select
- Cause: On these sites a required Yes/No radio question keeps its words in a plain text element next to the choices, so the reader named the group after its first choice ("Yes") and marked it not required; the planner then skipped it as optional and the site refused Next. Job 4cd32abd has nothing recorded, 
- Fix: When a radio or checkbox group's label is just one of its choices, the reader takes the text before its first choice, inside the nearest block holding only those choices, as the question; a "*" there marks it required, and groups read correctly before don't change.
- Files: `apply-assistant/extension/src/fill/generic-page.ts`, `apply-assistant/extension/test/radio-group-question.test.ts`

## 2026-12-23
- Problem: held: "…" needs you: Claude couldn't set it: This is the <employer> field for existing <employer>. The saved answers have no username or email, so I left it emp
- Cause: The login box for existing users was planned as an application field; the 12-22 reader fix now skips it. Still open: refusing the cookie banner was followed twice by a navigation about 2.2 s later, after which the attached resume no longer counted. That fits a page that reloads when you refuse cooki
- Fix: The "Closed the site's cookie banner" event now carries what was clicked: its tag, its words, a link's address without the query (or none when it can't be read), and whether a form holds it. If the page moved on at once, it says so. The click and its true/false result are unchanged.
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/src/fill/cookie-banner.ts`, `apply-assistant/extension/test/cookie-banner-what-was-clicked.test.ts`

## 2026-12-24
- Problem: held: No button to go on with on <employer>.successfactors.eu
- Cause: The site makes the new account inside the application form (email, password typed twice, then the questions, one "Apply" button). The navigator reads that page as a sign-in, and the sign-in step types the email and password but only recognises buttons worded like "Create account" or "Next", so it he
- Fix: After "No button to go on with", on a page read as a sign-in that has an Apply button and more than the four account boxes, the navigator hands the page as it is to the normal form fill. That fills the rest and clicks Apply once, and one trace event records the hand-off; every other hold is unchange
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-account-in-form.test.ts`

## 2026-12-24
- Problem: held: Claude: Page shows "…" from CloudFront. It's an error page with no application elements.
- Cause: The job link reached a CDN's "504 Gateway Timeout" error page. The navigator only recognises the browser's own error pages, so it read the page once, gave it to Claude, Claude called it closed, and the job was held without the page ever being loaded again. It happened twice, on two days, both on the
- Fix: On such a page the navigator records an event, waits 15, 30, then 45 seconds, and opens the same address again, up to three times; this is a plain page load, so no form is ever sent twice. If the error page is still there, it records that and goes on to Claude as before, so the recordings now show w
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-server-error-reload.test.ts`

## 2026-12-24
- Problem: held: The page says: Please enter all required fields:Please enter all required fields:This is a required field
- Cause: A required Yes/No question was read as an optional field named "Yes", so the plan skipped it. When the site refused Next, the page repair was given only the fields being filled, so Claude had no field to fix and the application was held.
- Fix: The controller keeps the page's skipped plan entries. When the site refuses the page, the repair is also offered those still on the page (not hidden, uploads or protected), after the usual ones and with their choices as shown now, and a trace event names them; a field Claude fixes is filled like any
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/test/repair-skipped-field.test.ts`

## 2026-12-24
- Problem: unconfirmed: Something went wrong: Node is either not clickable or not an Element
- Cause: Puppeteer throws "Node is either not clickable or not an Element" when no part of the button is inside the window after it scrolls; the button-picker only checks size and visibility. The email and … fields were clicked the same way 200 ms earlier, which rules out a hidden tab or a zero-size window. 
- Fix: When the Next or Submit click fails, the controller now logs an `unclickable` trace event, then holds as before. The event says whether the button has a box, whether it is outside the window and why (page scrolling off, fixed or clipped panel), what a click at its middle would hit, whether it is in 
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/src/fill/unclickable.ts`, `apply-assistant/extension/test/onward-unclickable-trace.test.ts`

## 2026-12-24
- Problem: held: Claude: Screenshot shows an Apply Now button, but the outline lists no clickable elements. The earlier Apply Now <employer> failed, and no form is visible
- Cause: The page's reader found nothing clickable, so Claude could only name the button by its words ("Apply Now"), which the navigator can't click, and the job was held. Why the reader saw nothing is still open, because nothing of the page was kept: the page was built in open shadow roots, closed shadow ro
- Fix: When the reader finds nothing clickable and Claude still answers "click" or "stuck", the navigator records one event per page. For each frame it gives buttons and links in the page and in open shadow roots, custom elements with no open root, window-sized canvases, iframes, the total frame count, the
- Files: `apply-assistant/extension/src/autopilot/nav-makeup.ts`, `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-nothing-clickable-makeup.test.ts`

## 2026-12-24
- Problem: held: Claude: Page says the career site is currently unavailable. APPLY NOW already clicked with no change, and the posting isn't marked closed.
- Cause: The employer's site was temporarily down: after the click on "APPLY NOW" it said the career site was currently unavailable, and the same host worked hours later. Claude rightly answered "stuck", but that hold reason isn't one that self-heal's daily retry recognises, so the job was held for a person 
- Fix: When Claude is stuck or says closed and the page or Claude says the site itself is down for now, the job is held as "The site says it's down for now, so it couldn't be reached" with a trace event, so self-heal's daily release puts it back after a day. Every other answer is held as before.
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-site-down.test.ts`

## 2026-12-24
- Problem: held: Claude: Page says "…" The posting is no longer listed.
- Cause: The closed-posting check didn't know the platform's wording "The job you are searching for is not available", so the page went to Claude, and a Claude "closed" is always held, never expired. I reproduced that wording being missed in Chromium; whether the real notice sat inside the top 1,200 characte
- Fix: Adds a fallback pattern (job/position/posting… "you are searching/looking for" + not available/unavailable/no longer active/doesn't exist), tried only when the other closed-wording patterns find nothing and over the same top-of-page area, so such a page now expires the job.
- Files: `apply-assistant/extension/src/autopilot/nav-page.ts`, `apply-assistant/extension/test/nav-closed-sought.test.ts`

## 2026-12-24
- Problem: held: "…" needs you: Claude couldn't set it: The consent checkbox is already checked in the outline and screenshot, so I made no changes.
- Cause: On forms built the Rails way, a hidden input with the checkbox's name and the value "0" comes first, so the name ref found it instead of the box. Clicking it threw "not clickable", and every check read "0", so a box Claude had really ticked still counted as unset and the run was held.
- Fix: When a fill fails and the ref's first match is a hidden input, the fill is tried again on the same ref with hidden inputs left out. Reading back such a ref reads the real field instead of the hidden "0", and a hidden input on its own still reads its own value.
- Files: `apply-assistant/extension/src/fill/generic-driver.ts`, `apply-assistant/extension/test/hidden-twin-checkbox.test.ts`

## 2026-12-24
- Problem: held: Claude: The job link landed on the <employer> generic homepage, which sells golf simulators. It shows no job posting or apply option, so the posting was l
- Cause: The job's only usable stored link was the employer's bare home page, which has no posting, so Claude rightly called it closed and the job was held. Still open: whether that link was the job's application link with a better job page link left unused, because the recordings only keep the link that was
- Fix: The "Autopilot opened" event now records which of the job's links it opened, and the job page link when it opened the application link instead; nothing else changes.
- Files: `apply-assistant/extension/src/autopilot/runner.ts`, `apply-assistant/extension/test/autopilot-opened-from.test.ts`

## 2026-12-24
- Problem: held: "…" needs you: Your answer "…" matches none of the form's choices
- Cause: The form had a required Yes/No field titled like a text field ("Expected Salary"), and Claude mapped it to the saved salary amount, which matches neither choice. The second ask that should work out Yes or No from the saved answers never ran, because it only spotted yes/no fields by question wording 
- Fix: cantTake` now also returns true when a field's only choices are Yes and No and the saved answer is neither, so the planner asks Claude once more for a Yes or No worked out from the saved answers (still checked by the unchanged pay gate). Nothing else changes.
- Files: `apply-assistant/server/src/plan/planner.ts`, `apply-assistant/server/test/yes-no-misfit.test.ts`

## 2026-12-25
- Problem: held: Claude: The job link redirected to a <employer> <employer> search page that says "…" The posting was taken down.
- Cause: The job's link redirected, before anything was clicked, to the site's job search filtered by the job's id, which said "No results found" (a removed posting). The plain-code reader doesn't know that wording, so the page went to Claude, and a "closed" from Claude is always held rather than expired.
- Fix: When no closed wording is found, the job's link redirected before any click, and the page has no Apply, form or sign-in but says "No results found" (or "0 jobs found", "no jobs match your search", and similar), the navigator reads it again 2.5 s later. If it still says so, it returns closed in the p
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-redirect-empty-search.test.ts`

## 2026-12-25
- Problem: held: Claude: The page says "…", so the posting is closed.
- Cause: The reader looks for closed wording only in the light-DOM text near the top of the page, so a notice inside a web component's shadow root or further down reads as nothing. Claude then sees it and says "closed", and a "closed" from Claude is always held. Which of the two placements happened on the re
- Fix: When Claude answers "closed", the navigator takes the words Claude quoted that match the existing closed patterns and looks for them in every frame's full text and open shadow roots. If they're found, the job expires as "The page says …"; if not, it's held exactly as before. Either way one event rec
- Files: `apply-assistant/extension/src/autopilot/nav-page.ts`, `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-closed-quoted.test.ts`

## 2026-12-25
- Problem: held: Claude: Page shows "…" No posting content or clickable elements are available.
- Cause: The job link reached the site's CDN, which spent about 10 seconds trying to reach the site's server and then showed its "504 Gateway Timeout" page; this happened on all four attempts at this site, the page was read once, and Claude called it closed, so the job was held. A fix from 12-24 now reloads 
- Fix: When the server's error page is still there after the three reloads, the navigator returns Claude's answer as before plus the error's words, and the unattended run holds the job as "The site kept answering with its error page, so it couldn't be reached (…)", which release-holds puts back a day later
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/src/autopilot/runner.ts`, `apply-assistant/extension/test/autopilot-server-error-held.test.ts`, `apply-assistant/extension/test/nav-server-error-stays.test.ts`

## 2026-12-25
- Problem: held: Claude: Built In requires logging in or signing up to apply; the "…" button opens sign-in. No application form is shown.
- Cause: The click-through link landed on a job board whose posting only offers the board's own log-in or sign-up, so Claude rightly held the job; the navigator saves the page on a "stuck" answer but not on a sign-in answer with nothing to click, so this held page was never saved.
- Fix: When Claude says a sign-in is needed and gives nothing to click, the navigator now saves the page and screenshot (capped at 20 seconds, as for "stuck") before holding, with the same hold reason as before.
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-board-sign-up.test.ts`

## 2026-12-25
- Problem: unconfirmed: "…" needs you: Claude couldn't set it: Stopped after # turns
- Cause: When none of the saved cities is listed on a required "preferred work location" list, Claude answers "unknown", and the closest-choice fallback skips Claude's answers. So the field went to the on-page operator with no value, which used all its turns scrolling for a city that isn't there, and the app
- Fix: When Claude leaves a required preferred-place choice list unanswered, Claude now picks the closest listed choice to the saved preferred cities (or current city) and country, and the pick is remembered. It's filled as an answer to confirm, flagged for review, and only if the pick is one of the listed
- Files: `apply-assistant/server/src/plan/plans-service.ts`, `apply-assistant/server/test/plan-preferred-place.test.ts`

## 2026-12-25
- Problem: unconfirmed: No Next or Submit button found
- Cause: On this site's application form, the button finder (`readOnward`) found no Next or Submit on every run that reached the end (4 of 4), even with the form fully filled; nothing recorded shows the button, so whether its wording is unknown, it sits in a header or nav, it isn't a button element, or it is
- Fix: When no Next or Submit is found, the run now records a `no-onward` trace event listing the page's buttons (words, tag, type, shown, disabled, in a form with fields, in a header/nav/footer, after a filled field) plus counts of forms, dialogs and frames, then holds exactly as before.
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/src/fill/no-onward.ts`, `apply-assistant/extension/test/no-onward-trace.test.ts`

## 2026-12-25
- Problem: held: "…" needs you: Field not found on the page; fill it yourself; no Claude steps: the field isn't on the page, so there's nothing for Claude to work
- Cause: Claude's read of the page began before the site redrew the form with new counter-made ids. It came back after the run had already re-planned from the redrawn page, replaced that fresh plan with ids that no longer existed, and the run held at "Country code" because its one re-read per page was spent.
- Fix: When Claude's read comes back, fields it names that match nothing on the page are swapped for the current plan's fields that are on the page and that Claude's read doesn't name, placed where the missing ones were. A trace event records which were swapped.
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/test/claude-read-drawn-again.test.ts`

## 2026-12-25
- Problem: held: Claude: Page shows a # Gateway Timeout error from CloudFront: "…" The posting can't be loaded, and no elements are available to click.
- Cause: The job's link hit a CDN "504 Gateway Timeout" page; the code at the time read it once, Claude called it closed, and the job was held for good (the 12-24 reload and 12-25 retry-a-day-later fixes now cover this). Still open, because it isn't recorded: why every load of this hiring system 504'd from 1
- Fix: When the server's error page stays after the three reloads, its event now also carries the page's HTTP status, the server's wait, the total load time, and cookie counts and sizes for that address (never names or values); the hold is unchanged and nothing new is sent over the network.
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-server-error-facts.test.ts`

## 2026-12-26
- Problem: held: The page says: Profile successfully imported.The Country field is required. This info is required. This info is required. This info is required. This info
- Cause: The hold message came from Oracle's screen-reader-only alert box, which builds up messages and never clears; the code running on Dec 18 counted it as a page error on every read, but code deployed by Dec 22 already reads it once and skips it (the Dec 22 runs on the same site show this). What still bl
- Fix: At review, fields filled earlier that read empty again now get one `emptied` trace event per page: whether the reference still finds them, their tag, type and role, how much text their box holds, their list's option and picked counts, and the class names of parts beside them that show text, never a 
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/src/fill/emptied.ts`, `apply-assistant/extension/test/emptied-trace.test.ts`

## 2026-12-26
- Problem: held: Claude: Page says "…" The job posting is gone or removed.
- Cause: The careers page at the job's address said "The page you are looking for does not exist." The plain-code reader only knows the "doesn't exist" spelling, so it read no closed wording. Claude's "closed" quote also matched none of the known patterns, so it was thrown out before the page was even checke
- Fix: Adds `PAGE_GONE` ("the page you're looking/searching for does not exist / no longer exists / could not be found"). Both the page reader and the Claude-quote check try it only when the other closed patterns find nothing, so such a page expires in its own words without asking Claude.
- Files: `apply-assistant/extension/src/autopilot/nav-page.ts`, `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-closed-page-gone.test.ts`

## 2026-12-26
- Problem: held: The page says: Required and still empty: Enter Email address (Required)
- Cause: The posting page's "email this job" box (a "Your name" field whose id contains both "email" and "name", plus a recipient email) met the page reader's name-and-email test for a form. So the navigator thought the application was already on screen, never clicked Apply Now, and the run stopped on the jo
- Fix: The page reader now also says when only share or job-alert box fields make the page look like a form. In that case the navigator clicks the posting's untried Apply buttons first, logs a trace event saying so, and treats the page as the form only once every Apply has been tried, as before.
- Files: `apply-assistant/extension/src/autopilot/nav-page.ts`, `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-share-job-box.test.ts`

## 2026-12-26
- Problem: held: "…" needs you: An opt-in, not just consent: your call
- Cause: The Workday question describes the employer's background checks first and asks "Please acknowledge." only at the end. The rule for background-check consent only matches when the verb ("acknowledge", "agree"…) comes before "background check", and the words "disclose" and "complete" in the text sent i
- Fix: In `server/src/plan/classify.ts`, a choice field that mentions a background check and whose last sentence only asks for an acknowledgement ("Please acknowledge.", "Do you acknowledge?") is treated as background-check consent. It is answered only when the saved answer is Yes. It still goes to the app
- Files: `apply-assistant/server/src/plan/classify.ts`, `apply-assistant/server/test/plan-personal-facts.test.ts`

## 2026-12-27
- Problem: unconfirmed: The site refused the page: Your form needs correctionsMissing entry for required field: Phone
- Cause: Claude's close read came back mid-run and put the phone's failed country button back into the plan after Phone was filled. Picking a country in that button resets the phone box to just `+91 `, and the review check counts that as filled, so the form was sent without a number.
- Fix: At review, a field that was filled with a phone number and now shows only a dial code is filled once more (once per page, like an emptied field), and is listed as "empty again" if it still reads that way.
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/src/fill/dial-code.ts`, `apply-assistant/extension/test/dial-code-reset.test.ts`

## 2026-12-27
- Problem: held: "…" needs you: Claude couldn't set it: Marked field is Given Name(s), not the bp employment question. Saved first name is private, so I left it empty.
- Cause: On a form whose fields all sit inside one wrapper with "field" in its class, and whose labels aren't linked to their inputs, the plan reader named every such field after the wrapper's first label, the opening yes/no question. "Given Name(s)" was therefore planned as that question, the saved first na
- Fix: When the box's first label has another visible field between it and the current field, the reader uses the nearest label before the field instead, provided no field lies between them and it isn't linked to another field. If none is found, it keeps the old label.
- Files: `apply-assistant/extension/src/fill/generic-page.ts`, `apply-assistant/extension/test/box-label-whole-form.test.ts`

## 2026-12-27
- Problem: held: Claude: General <employer> page listing # roles; the <employer> job is unknown, so I can't choose which Apply link to follow.
- Cause: The question asking Claude what to click never said which job was being applied to. When a home-page link led to a careers page listing 9 roles, Claude couldn't choose one and the job was held.
- Fix: The extension passes the queued job's title, employer and place to the form search and on to the server as `forJob`. The server accepts it without ever refusing a page over it, adds a `<job>` line to the prompt, and tells Claude to click the matching role on a page listing several, or answer as befo
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/src/autopilot/runner.ts`, `apply-assistant/extension/src/lib/api.ts`, `apply-assistant/extension/test/nav-names-the-job.test.ts`, `apply-assistant/server/src/claude/navigate.ts`, `apply-assistant/server/test/navigate-names-the-job.test.ts`

## 2026-12-27
- Problem: held: Claude: Apply Now was already clicked and nothing changed. No other apply link or form is visible, only a "…" button with no modal showing.
- Cause: Apply was clicked about 2.5 s after the page loaded and nothing visibly changed; the button has no link and the navigator never clicks it twice, so Claude was stuck and the job was held. What is still open: whether the page's script wasn't ready yet, a modal opened that the change check can't see, o
- Fix: Before each navigator click it reads the button and page, and when the click changed nothing and there's no link to open, it records one event right after the click's own event: time since load, whether a framework had the button, page changes after the click (not counting the navigator's own marks)
- Files: `apply-assistant/extension/src/autopilot/nav-click-facts.ts`, `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-click-changed-nothing.test.ts`

## 2026-12-27
- Problem: held: "…" needs you: Claude couldn't set it: The "…" radio is already selected, so I made no changes.
- Cause: A Yes/No question was drawn as a radio group whose radios the page reader missed, so the run filled the group container, and reading a container returns all its text ("YesNo") instead of the checked option. The dropdown attempt, Claude's steps and both takeovers were all refused although "No" was ch
- Fix: A radio group containing radios now reads back as its checked option's label (empty when none), and when the dropdown attempt fails on such a group of two or more radios, the driver picks among its radios with the existing radio picker; everything else keeps its old behaviour.
- Files: `apply-assistant/extension/src/fill/generic-driver.ts`, `apply-assistant/extension/src/fill/generic-page.ts`, `apply-assistant/extension/test/radiogroup-read-back.test.ts`

## 2026-12-27
- Problem: held: The page says: Degree is empty again: check it on the page
- Cause: On a second fill, clearing the dropdown's search box also empties the box that shows its pick. The "already selected" shortcut reads the pick from the open list's mark, presses Escape and reports success, leaving the box empty, so review holds the run as "empty again".
- Fix: In `chooseFromList` (`extension/src/fill/generic-driver.ts`), if the field reads empty after the "already selected" Escape, a new `pickAgain` opens the list again, clicks the choice and checks the box shows it. If that fails, the old result is returned unchanged.
- Files: `apply-assistant/extension/src/fill/generic-driver.ts`, `apply-assistant/extension/test/picked-box-emptied.test.ts`

## 2026-12-27
- Problem: unconfirmed: The page says: You have # issues that need to be fixed before you can submit your application.
- Cause: On section 3, the review clicked Next while Claude's background read was re-filling "Employer Name" in the added job entry, so the site refused to save the entry and then refused the application at Submit. Still open: the recordings don't list the three issues, and the site landed back on section 2 
- Fix: sendOn` in `extension/src/fill/controller.ts` now does nothing while a field is being filled, and records "Next or Submit waits"; the fill then returns to review and sends the page once. The test is `extension/test/onward-while-filling.test.ts`.
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/test/onward-while-filling.test.ts`

## 2026-12-27
- Problem: unconfirmed: The site refused the page: Required and still empty: Password
- Cause: After a guest submits, Workday sends them back to the career-site home with the new application's id in the address. On this site that page showed no wording the confirmation check knows, only an optional "create an account" box with a required Password field, which was read as the site refusing the
- Fix: The Workday driver's confirmation check, only when the usual text and address checks say no, now counts the application as submitted when the address carries a non-empty `Job_Application_ID` and is no longer on the `/apply` pages.
- Files: `apply-assistant/extension/src/fill/workday-driver.ts`, `apply-assistant/extension/test/workday-guest-submitted.test.ts`

## 2026-12-27
- Problem: held: "In line with U.S. export control laws, <employer> may gather nationality details for specific roles to determine licensing or technology control needs. T
- Cause: Workday's page reader kept only the first 500 characters of a question, so a long questionnaire label (intro, then a country list, then the question) reached the planner without its question. The sanctions rule then found nothing it could answer from and held the job; the question's exact ending and
- Fix: A Workday label over 500 characters now keeps its start and its end (where the question is) and the whole text goes along as `fullLabel`; the sanctions rule looks for your country and citizenship in the whole text and holds when even that was cut.
- Files: `apply-assistant/extension/src/fill/workday-driver.ts`, `apply-assistant/extension/test/workday-driver.test.ts`, `apply-assistant/server/src/plan/form-schema.ts`, `apply-assistant/server/src/plan/planner.ts`, `apply-assistant/server/src/plan/workday-schema.ts`, `apply-assistant/server/test/plan-workday.test.ts`

## 2026-12-28
- Problem: unconfirmed: The site refused the page: Choose Yes or No.
- Cause: The site draws its Yes/No question as a group of `role=radio` buttons with hidden, unnamed native copies, so the reader never sees it; Claude's close read found it (the `acc0x…` ref in this job's events) but every field it finds was added optional with no choices, so with no saved answer it was skip
- Fix: The close read now gives `required` and the choices for each field it finds (older saved maps stay optional, and a saved close read from before is asked again once). The driver gets a fallback, after the existing ways fail or leave no button checked, that clicks the matching `role=radio` button and 
- Files: `apply-assistant/extension/src/fill/generic-driver.ts`, `apply-assistant/extension/src/fill/generic-page.ts`, `apply-assistant/extension/test/radiogroup-role-radio.test.ts`, `apply-assistant/server/src/claude/page-map.ts`, `apply-assistant/server/test/missed-required.test.ts`

## 2026-12-28
- Problem: held: Claude: This is a <employer> source code repository (<employer>), not a job posting. It has no Apply button or application form.
- Cause: Autopilot always opens a job's application link first. For this job that was a code-repository page linked from its Hacker News comment, and when Claude found nothing to apply with there the job was held without the job page ever being tried.
- Fix: In `extension/src/autopilot/runner.ts`, when the opened link was the application link and the job has a different job page, autopilot opens that page once in the same tab and looks again before holding or asking. It does this only when Claude was stuck or called it closed in its own words, and never
- Files: `apply-assistant/extension/src/autopilot/runner.ts`, `apply-assistant/extension/test/autopilot-job-page-fallback.test.ts`

## 2026-12-28
- Problem: held: The form couldn't be opened or read
- Cause: The generic reader builds a checkbox group's reference from its `name`, and Ashby (reached here through autopilot's new tab, so read generically) names each multi-select checkbox by its choice's words, so a long choice gives a reference over the server's 300-character limit and the server refuses th
- Fix: A reference over 300 characters is replaced by the reader's own `data-ac-ref` mark, put on every choice of a group and kept between reads, and a field's key is cut to the 200 characters the server takes.
- Files: `apply-assistant/extension/src/fill/generic-page.ts`, `apply-assistant/extension/test/long-ref-mark.test.ts`

## 2026-12-28
- Problem: held: Claude: The job link redirected to <employer>' general openings list, not the specific posting, so the posting was likely taken down.
- Cause: The link redirected to the employer's general openings list, and Claude was not told the job's title then (that came on Dec 27) and was instructed to call such a list closed. Whether the job was on the list, or the list was still loading, can't be known because nothing about the page was saved; that
- Fix: When Claude answers "closed" and the page doesn't show its words, the navigator records one event and keeps a page snapshot; the event says whether the link redirected there, the number of clickable elements, how much text there is, and which links carry the job's title. The hold is unchanged.
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-closed-list-facts.test.ts`

## 2026-12-28
- Problem: held: Claude: Both Apply now buttons did nothing; only an Olivia chat overlay is showing, with no form or other apply link.
- Cause: The first "Apply now" click reached its button but opened nothing the next read could see, and Claude's second click never reached a button while a chat window was on screen. Still open, because neither the page nor the click point was recorded: a chat window covering the buttons, a dropdown toggle 
- Fix: The "changed nothing" event now also records what a click at the button's middle reaches (itself, or for example "iframe (fixed)"), and its aria-expanded before and after. For a dropdown toggle it records how many menu items are showing and how many have a web link, and it counts frames on show befo
- Files: `apply-assistant/extension/src/autopilot/nav-click-facts.ts`, `apply-assistant/extension/test/nav-click-reaches.test.ts`

## 2026-12-28
- Problem: noticed: readOnward` takes a job page's bare "Apply"/"Apply now" for Submit even when nothing on the page is filled, which marked applications as sent and ended them "unconfirmed" (jobs 32c9be63, a40dc411 and 5c2f7108 on 15 Dec, cd68b5c6 on 17 Dec).
- Cause: The button finder counts a bare "Apply"/"Apply now" as a Submit even when nothing on the page is filled. In cd68b5c6 the run started on the job's description page, whose only fields were a region dropdown; its "Apply Now" was saved as "sending" and clicked, and the application ended "unconfirmed" as
- Fix: A bare "Apply"/"Apply now"/"Jetzt bewerben" with nothing filled on the page is clicked to move on to the form, never saved as sending or sent; Submits on filled forms work as before.
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/src/unattended/page-parts.ts`, `apply-assistant/extension/test/onward-job-page-apply.test.ts`

## 2026-12-28
- Problem: noticed: One job on 12-15 was held as "security check (a captcha)" after nine identical "no Apply button found" reads; the page probably never finished drawing, and was misread as a captcha (`navigator.ts` drawing loop).
- Cause: A job board's apply-redirect page, opened in a new tab, still started with robot-check words after 9 reads over 33 s, so it was held as a captcha. Whether it was a real anti-bot check (more likely) or a page that never finished loading isn't recorded, because this hold path kept nothing about the pa
- Fix: Before the "security check (a captcha)" hold, the navigator now writes one event (matched words and where, number of reads and changes, visibility, focus, load state, whether a frame drew within 1 s, frame sites) and saves the page's snapshot; the hold itself is unchanged.
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-security-check-trace.test.ts`

## 2026-12-29
- Problem: noticed: One job on 12-15 was marked "Clicking Apply opened a login dialog", yet the page was still filled and Apply was clicked as Submit, ending "unconfirmed", and the click was saved as the site's working way to the form (`navigator.ts` "login" answer and `remember()`).
- Cause: When Claude answers "login", the navigator still takes a page with an email box and no password box for an email-first application form. A sign-in dialog that asks for the email first, opened over the job page by its Apply, matches that, so the run filled it, took the job page's Apply behind it for 
- Fix: The email-only shortcut is taken only when no Apply button already clicked is still on the page; otherwise Claude's sign-in answer stands (sign in through the button Claude names, or hold with the page saved, as before), nothing is saved as the way to the form, and an event says why.
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-signin-dialog-email.test.ts`

## 2026-12-29
- Problem: noticed: A job-alerts page behind a sign-in on an iCIMS site was taken for the application form, so the run filled email and location and was held for "No Next or Submit button found" (job 4d9a226a, 12-17 03:31).
- Cause: On a careers page that embeds the application in a frame, the navigator calls it "the form" because of the frame, but the run reads whichever frame has the most fields. That was the page itself, with its job-alerts box, a hidden check field and a cookie panel, so the run filled job alerts instead of
- Fix: After picking the frame with the most fields, if that is the page itself and it doesn't look like an application by the navigator's rules (`readNavPage`), the run switches to a child frame that does (and isn't only a job's own share or alerts boxes). In every other case nothing changes.
- Files: `apply-assistant/extension/src/fill/generic-driver.ts`, `apply-assistant/extension/test/generic-embedded-form-frame.test.ts`

## 2026-12-29
- Problem: noticed: 9 jobs whose link leads to a job board were held as "not opened automatically", the largest held group in the report (job db30a64f among others).
- Cause: The redirect link sends most of its jobs straight to a blocked job board, which the navigator holds by rule, before it records any event. So the recordings show neither which board nor whether its address carried the employer's own link, and whether a fallback could save these jobs is still open.
- Fix: Just before the board hold, the navigator writes one "navigate" event. It records the address the tab ended on, its host, the job's link, the tab title, the hop number, and any carried `?url=` employer link. The hold and its reason are unchanged.
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-board-landing-trace.test.ts`

## 2026-12-29
- Problem: noticed: Other removed postings still went to Claude and were held instead of expiring: "You can't view this job…" (probably a curly apostrophe the pattern doesn't match, job 73933046), and "No Opening Found", which the pattern should match but didn't (job f7ba0fa4).
- Cause: The closed-posting patterns accept only a straight apostrophe (`can'?t view this`, `doesn'?t exist`, `could ?n[o']?t`), so a page saying "You can’t view this job" read as not closed and went to Claude. Claude's quote of that notice failed the same patterns, so it was dropped before the page was chec
- Fix: When no closed wording is found, the reader retries all five closed patterns on the title, headings and top of the page with ‘ and ’ replaced by a plain apostrophe. The Claude-quote check also accepts a quote that matches once its apostrophes are made straight, then looks for it on the page as befor
- Files: `apply-assistant/extension/src/autopilot/nav-page.ts`, `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-closed-curly-apostrophe.test.ts`

## 2026-12-29
- Problem: noticed: A Greenhouse job whose link redirected to the company's homepage (job 68cc0d63), with no form and no Apply button, was still started as a form run instead of being held as "no application form here".
- Cause: For a job on a known system (Greenhouse, Ashby, Lever), autopilot only checks the posting for being closed, and `navigator.ts` then reports any open page as "the form", even one with no form and no Apply button. The only earlier guard, `endedOnHomePage`, matches just a bare `/` with no query, so a h
- Fix: In that case the navigator writes a trace line saying the link redirected to an empty page, stops treating the page as the form, and marks any result other than "form" as `elsewhere`. The runner then holds the job unattended, or asks the user when someone is watching, instead of starting the run; if
- Files: `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/src/autopilot/runner.ts`, `apply-assistant/extension/test/autopilot-redirected-held.test.ts`, `apply-assistant/extension/test/nav-redirected-no-form.test.ts`

## 2026-12-29
- Problem: noticed: No Next or Submit button found" held jobs after their Apply button had already been clicked (9e827c70, a59d5259).
- Cause: On an Oracle Candidate Experience last step, the site opens a modal "Before submitting" notice (only OK and ×) after the fields are filled; it covers SUBMIT, so the button finder correctly returns none and the run holds. The 8 Recruitee holds have the same message but no saved page, so their cause i
- Fix: When no Next or Submit is found, the run closes a modal notice that only informs (OK or close, no fields, no undo or sensitive words), logs that, and looks for the button again for 3 seconds; otherwise it holds exactly as before.
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/src/fill/notice.ts`, `apply-assistant/extension/src/unattended/dialogs.ts`, `apply-assistant/extension/test/onward-notice-dialog.test.ts`

## 2026-12-29
- Problem: noticed: The form couldn't be opened or read" held job 49e64c0d after Claude clicked an "Apply at …" link.
- Cause: The job was held because its run failed to start twice after Claude's "Apply at …" click, but why is unknown: its trace was pruned, and several start failures were never recorded anyway (form tab gone, tab not tracked or made active, another run still open). Which one hit this job is still open.
- Fix: When an unattended run can't start, the job's trace now gets an error event "The run couldn't start: <reason>" with the form tab's state (gone, or its address, title and load status), including when another run was still open. Nothing else about the run changes.
- Files: `apply-assistant/extension/entrypoints/sidepanel/main.ts`, `apply-assistant/extension/src/fill/run-tab.ts`, `apply-assistant/extension/src/fill/start-failure.ts`, `apply-assistant/extension/test/start-failure-trace.test.ts`

## 2026-12-29
- Problem: noticed: The generic driver's `errorSelector` (`extension/src/fill/generic-driver.ts:120`) misses this site's error class (`cruxErrMsg`), so its "Please enter a valid X" message on review and the refusal after Submit went unseen (job 6bc3).
- Cause: Two sends on this site's own form got no confirmation. It's still open whether the site rejected them with a message under a class the generic error selector doesn't cover, or confirmed in words the run doesn't know. No page from these jobs was saved, and the reported class name appears nowhere in t
- Fix: Before every "No confirmation after Submit" hold, the run now records an `after-submit` event. It lists the error-looking messages the driver's selector missed (with their class), the fields marked invalid (by label only), and the page's headings or confirmation wording. The hold itself is unchanged
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/src/fill/trusted.ts`, `apply-assistant/extension/src/fill/unseen-errors.ts`, `apply-assistant/extension/test/unseen-errors-trace.test.ts`

## 2026-12-29
- Problem: noticed: No confirmation after Submit" left 7 applications unconfirmed in the report (for example jobs 32c9be63 and a40dc411); not looked into.
- Cause: After Submit, the thank-you page drew its message a few seconds after it loaded. The run checked for a confirmation while only a footer heading was there, took the page as a new form page with nothing to fill, and then `sendOn` held "No confirmation after Submit" without checking the now-drawn page 
- Fix: In `sendOn`, when Submit was already clicked and the page after it has nothing to fill, the page is read again for a confirmation; if it reads as one, the application is saved as submitted with a trace event, otherwise it is held exactly as before (test in `extension/test/confirm-drawn-late.test.ts`
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/test/confirm-drawn-late.test.ts`

## 2026-12-29
- Problem: noticed: When the resume upload inside an application dialog fails (401 from the site's upload address, job 32c9), the run doesn't notice, and goes on to look for Submit.
- Cause: attachFile` reported success as soon as the file input held the file. The site's upload request answering 401 was written to the trace but nothing acted on it, so the run took the resume as attached and went on to Submit.
- Fix: An upload the site refuses (HTTP error, or the connection failing but not cancelled) now fails the resume step with what the site answered. The run's usual handling of a failed step follows: it re-reads the page, tries the upload again, then waits for a person. Uploads that are accepted, still going
- Files: `apply-assistant/extension/src/fill/generic-driver.ts`, `apply-assistant/extension/src/fill/trusted.ts`, `apply-assistant/extension/test/upload-refused.test.ts`

## 2026-12-30
- Problem: noticed: The pages for job f32b and the two Lever jobs (695f, e970) weren't saved and the send event doesn't say whether the button was inside the form, so the cause of those "No confirmation" results can't be seen from the recordings.
- Cause: Still open. The named jobs' recordings are gone, and the send event never said whether the button was in the form, so a "No confirmation" from a click that sent the filled form looks the same as one that sent nothing. Three such results in this window clicked a bare "Apply" with almost nothing fille
- Fix: The button read used before every Next or Submit now also returns `inForm` (the button is inside a form with fields, or tied to one by `form=`) and `filledOutside` (how many filled fields are outside that form). The send event includes both; nothing that is clicked or held changes.
- Files: `apply-assistant/extension/src/unattended/page-parts.ts`, `apply-assistant/extension/test/onward-in-form-trace.test.ts`

## 2026-12-30
- Problem: noticed: Two Ashby applications were reported unconfirmed after Submit with "The site refused the page: CAPTCHA on the page" (ea28ac1f, 1fb94dcb, 14 December), with an invisible captcha on the form.
- Cause: After Submit, the check found a captcha challenge frame on the Ashby form and held the application at the first look after 8 seconds. The recordings can't tell whether a real picture challenge was in view or a frame was counted while off screen, covered, or in an unseen tab (my rebuilt page showed t
- Fix: Before the unchanged "site refused the page: CAPTCHA" hold after Submit, one `captcha-seen` event records each challenge frame's size and position, whether it is inside the window and on top, its visibility and opacity, whether the tab was visible and focused, and how many captcha answer boxes hold 
- Files: `apply-assistant/extension/src/fill/challenge-seen.ts`, `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/test/captcha-seen-trace.test.ts`

## 2026-12-30
- Problem: noticed: A German form's "Vor- und Nachname" (full name) field was held after Claude's retry stopped at 4 turns, after a stall on the phone country-code list (8400e8cd).
- Cause: The country list beside the phone number on this system's German forms names countries in German, and the matching in `countries.ts` only knows … names, codes and dial codes. So the driver found "No choice matching" and Claude needed three slow tries for that one field. That is the stall before the 
- Fix: When no choice names the answer's country in …, by its code or by its dial code, the choice is matched by the country's name in 15 other languages as the browser itself words them (`Intl.DisplayNames`). That covers exact names, and names shown twice like "IndienIndien", but never a longer name that 
- Files: `apply-assistant/extension/src/fill/countries.ts`, `apply-assistant/extension/test/country-other-language.test.ts`

## 2026-12-30
- Problem: slow field on workday: Field of Study
- Cause: When a single-answer Workday search has only one match, Workday picks it by itself and opens no list, but the driver waited the full 5 s for a list that never comes. On the slow step this happened three times (the remembered pick, "Other", and Claude's choice), and a pick reused "as before" was sear
- Fix: A search on a single-answer Workday field now stops waiting for a list as soon as the field shows a new pick with no list on screen. A remembered pick that Workday already put in the field is no longer searched for a second time.
- Files: `apply-assistant/extension/src/fill/workday-driver.ts`, `apply-assistant/extension/test/workday-only-match-no-wait.test.ts`

## 2026-12-30
- Problem: slow field on workday: Disability
- Cause: When Claude sees an optional list's choices and says none is the answer, the chooser treats that like an error, and the driver only reports "No result matching … was kept". The run then tries the same list again with the generic filler, Claude's steps, a close read and refill, and takeovers, about 9
- Fix: The chooser in `run-page.ts` notes when Claude saw the choices and had no answer. For an optional field that still failed after that, `controller.ts` records a decision event and leaves the field empty without the generic filler, saved steps, close read or takeover, and autopilot then skips it as it
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/src/fill/run-page.ts`, `apply-assistant/extension/test/declined-list-optional.test.ts`

## 2027-01-01
- Problem: died: The run went silent after: error
- Cause: Autopilot started Ashby jobs that had only just been matched, before their form was fetched. Lookup passes stop after 3 rounds, so the fetch landed 4 to 40 minutes later, and a missing stored form stopped the run before it opened, so the job was held.
- Fix: When the server answers the plan request with "not plannable" (no stored form), the run records why and fills the page's own form with the generic reader instead of giving up. Any other plan error still stops the start as before.
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/src/fill/stored-plan.ts`, `apply-assistant/extension/test/plan-not-fetched.test.ts`

## 2027-01-02
- Problem: held: The page says: Error: The field Salary Currency is required and must have a value.
- Cause: After an answer, the site drew the required currency list just after the extension looked for new fields but before it read the page to plan them. The plan had the list, but the extension kept only what the earlier look had seen, and the read marked the list as known, so it was never filled and the 
- Fix: In `fillNewFields`, besides the fields the look reported, a planned field whose ref isn't among the page's earlier entries (filled or skipped) and isn't marked to skip is now also filled. When nothing new is on the page, the check still ends.
- Files: `apply-assistant/extension/src/fill/controller.ts`, `apply-assistant/extension/test/new-field-drawn-during-read.test.ts`

## 2027-01-02
- Problem: held: Claude: Page says "…"
- Cause: The posting's page said "This position is not currently accepting applications.", which no closed wording matched, because the known wording is "not accepting applications" without "currently". So plain code read nothing as closed, and the check on the model's correct quote threw the quote out on th
- Fix: A new pattern for "not / currently not (currently / presently / now) accepting applications / applicants / candidates" is tried only after all existing closed wordings find nothing, near the top of the page and in the model's quote, so such a posting expires in the page's own words.
- Files: `apply-assistant/extension/src/autopilot/nav-page.ts`, `apply-assistant/extension/src/autopilot/navigator.ts`, `apply-assistant/extension/test/nav-closed-not-currently-accepting.test.ts`

## 2027-01-02
- Problem: held: Claude: Page says "…" No application form is available, since the candidate already applied.
- Cause: The same posting was in the job list twice, from a job board's link and from the company's own site. The company's copy was submitted and confirmed at 04:05 and then left the queue. The picker only skips a second copy while its twin is still in the queue, so it picked the copy at 08:00 and 09:30, an
- Fix: Before each round picks a job, the queue drops any job with the same company and title as one sent or maybe sent in the last 30 days, whether by auto-apply or per Job Ops, and logs which job it's a copy of.
- Files: `apply-assistant/auto-apply/apply.ts`, `apply-assistant/auto-apply/sent-copies.ts`, `apply-assistant/server/test/auto-apply-sent-copies.test.ts`
