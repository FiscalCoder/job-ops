# Self-heal log

What self-heal changed, newest last. How it works: `apply-assistant/self-heal/README.md`.

## 2026-12-14
- Problem: died: The run went silent after: send
- Cause: after Save and Continue, the Workday step was read with no time limit, so a page that never answered left the run waiting
- Fix: that read now gives up like the other page reads, and the run goes on or is held with a reason
- Files: `apply-assistant/extension/src/fill/workday-driver.ts`, `apply-assistant/extension/test/workday-step-hang.test.ts`
- Note: first trial round; checked and added by hand
