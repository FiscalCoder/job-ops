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
