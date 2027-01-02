import { describe, expect, it } from "vitest";
import { handsOver } from "../src/unattended/hand-over";

/** Hold reasons as saved on real jobs (2026-12 and 2027-01). */
describe("which stuck forms are left open for you", () => {
  it.each([
    "No Next or Submit button found",
    "The page says: Required and still empty: Overall Result (GPA)",
    `"Expected salary" needs you: No saved answer`,
    `Unsure about "Team size led": Not in your resume or saved answers: 12`,
    "The site refused the page: You have 1 issue that needs to be fixed before continuing",
    "Next didn't move the page on",
  ])("%s", (reason) => expect(handsOver(reason)).toBe(true));

  it.each([
    "The form shows a captcha",
    "The page says: CAPTCHA on the page: solve it there",
    `"Captcha" needs you: Claude: Captcha must be solved by the candidate`,
    "Next didn't move the page on: a captcha on the page isn't solved",
    "The site shows a security check (a captcha)",
    "idmsa.apple.com wants a sign-in and shows no way to make an account",
    "Claude: Application requires signing in; the page offers only social sign-in options",
    "The page says: Please sign in to continue",
    "The page says: Apply - Staff Software Engineer",
    "It leads to LinkedIn or a job board: not opened automatically",
    "The link is broken (404 - Page Not Found)",
    "This application may already have been sent",
  ])("not %s", (reason) => expect(handsOver(reason)).toBe(false));
});
