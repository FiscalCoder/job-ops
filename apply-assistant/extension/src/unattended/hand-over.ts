/**
 * A form that got stuck with nothing sent is handed to you in the browser it is open in
 * (auto-apply/hand-over.ts keeps that open for two hours). Only what a person can put right on the
 * page itself: never a captcha (this browser isn't trusted with one), a sign-in, or a page that
 * isn't the form.
 */
const ON_THE_PAGE =
  /^("[\s\S]*" needs you|Unsure about|The page says:|The site refused the page|No Next or Submit button|Next didn't move|"[\s\S]*" can't be clicked|This page started over|It took longer than)/;
const NOT_HERE = /captcha|security check|\bsign(ing|ed)?[ -]?(in|up)\b|\blog ?in\b|already (applied|been sent|have an account)|no longer|expired|^The page says: Apply - /i;

export const handsOver = (reason: string): boolean => ON_THE_PAGE.test(reason) && !NOT_HERE.test(reason);

/** How an application you finished this way is saved; auto-apply's daily limit leaves it out (pick.ts). */
export const FINISHED_BY_YOU = "Finished by you";
