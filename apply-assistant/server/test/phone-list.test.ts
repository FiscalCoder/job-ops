import { expect, it } from "vitest";
// @ts-expect-error a plain script of the web page
import { phoneGroup } from "../public/phone.js";

const group = (reason: string, status = "held") => phoneGroup({ jobId: "j", status, reason });

it("sorts what waits for the phone, and leaves out what a phone can't help", () => {
  expect(group("Couldn't get past the sign-in: Not a site to have an account on")).toBe("account");
  expect(group("idmsa.apple.com wants a sign-in and shows no way to make an account")).toBe("account");
  expect(group("Claude: Application requires signing in; the page offers only social sign-ins")).toBe("account");
  expect(group("The form shows a captcha")).toBe("captcha");
  expect(group("No confirmation after Submit: a captcha on the page isn't solved", "unconfirmed")).toBe("captcha");
  expect(group('"Captcha" needs you: Claude: Captcha must be solved by the candidate')).toBe("captcha");
  expect(group("The page says: Required and still empty: Overall Result (GPA)")).toBe("stuck");
  for (const reason of ["The link is broken (404 - Page Not Found)", "It leads to LinkedIn or a job board: not opened automatically", "Claude: Page says \"Sorry, this job has expired\""]) expect(group(reason)).toBeNull();
  // One that may have been sent is never offered again.
  expect(group("No confirmation after Submit", "unconfirmed")).toBeNull();
  expect(group("", "submitted")).toBeNull();
  expect(phoneGroup(undefined)).toBeNull();
});
