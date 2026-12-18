import { describe, expect, it } from "vitest";
import {
  codeIn,
  linkMark,
  linksIn,
  pickVerification,
  type VerificationEmail,
} from "./verification-mail";

const email = (over: Partial<VerificationEmail>): VerificationEmail => ({
  from: "Itron <itron@myworkday.com>",
  subject: "Verify your candidate account",
  text: "",
  links: [],
  ...over,
});
const itron = { host: "itron.wd5.myworkdayjobs.com", employer: "Itron, Inc." };
const databricks = { host: "job-boards.greenhouse.io", employer: "Databricks" };

describe("codeIn", () => {
  it.each([
    ["Your verification code is: 481920", "481920"],
    [
      "Use this security code to apply:\n\nQ7xK2mPa\n".replace(
        "Q7xK2mPa",
        "Q7XK2MPA",
      ),
      "Q7XK2MPA",
    ],
    [
      "Copy and paste this code into the security code field\n4 8 1 9 2 0\n",
      "481920",
    ],
    ["Your one-time passcode:\n739104", "739104"],
    [
      "Copy and paste this code into the security code field on your application:\n\nQjXkTrWz\n\nAfter you enter the code, resubmit your application.",
      "QjXkTrWz",
    ],
  ])("reads %j", (text, code) => {
    expect(codeIn(email({ subject: "Your code", text }))).toBe(code);
  });

  it("finds none in ordinary mail", () => {
    expect(
      codeIn(email({ subject: "Thanks for applying", text: "Ref 20261213" })),
    ).toBeNull();
    expect(
      codeIn(email({ subject: "Code", text: "A code is required to go on" })),
    ).toBeNull();
  });
});

describe("pickVerification", () => {
  it("never takes another sender's code", () => {
    const bank = email({
      from: "HDFC Bank <alerts@hdfcbank.net>",
      subject: "OTP",
      text: "Your OTP is: 993311",
    });
    expect(pickVerification([bank], itron)).toBeNull();
  });

  it("wants the employer named when the system serves many", () => {
    const from = "no-reply@us.greenhouse-mail.io";
    const other = email({
      from,
      subject: "Scopely security code",
      text: "Code: 111222",
    });
    const mine = email({
      from,
      subject: "Databricks security code",
      text: "Code: 333444",
    });
    expect(pickVerification([other], databricks)).toBeNull();
    expect(pickVerification([other, mine], databricks)?.code).toBe("333444");
  });

  it("takes a confirmation link only back to the site", () => {
    const good =
      "https://itron.wd5.myworkdayjobs.com/en-US/Careers/activate/abc?x=1";
    const text = "Please verify your account";
    expect(
      pickVerification(
        [email({ text, links: ["https://evil.example/verify", good] })],
        itron,
      )?.link,
    ).toBe(good);
    expect(
      pickVerification(
        [email({ text, links: ["https://evil.example/verify"] })],
        itron,
      ),
    ).toBeNull();
  });

  it("looking back: a confirmation link not opened before, never a code", () => {
    const first = "https://itron.wd5.myworkdayjobs.com/en-US/Careers/activate/one";
    const second = "https://itron.wd5.myworkdayjobs.com/en-US/Careers/activate/two";
    const text = "Please verify your account. Your code is 481920";
    const mails = [email({ text, links: [second] }), email({ text, links: [first] })];
    expect(pickVerification(mails, itron, { older: true })).toEqual({ code: null, link: second });
    expect(pickVerification(mails, itron, { older: true, opened: [linkMark(second)] })?.link).toBe(first);
    expect(pickVerification(mails, itron, { older: true, opened: [linkMark(second), linkMark(first)] })).toBeNull();
  });

  it("takes a link to set a new password, only back to the site", () => {
    const reset =
      "https://itron.wd5.myworkdayjobs.com/en-US/Careers/passwordreset?token=abc";
    const text = "Click the link below to reset your password.";
    expect(
      pickVerification(
        [email({ text, links: ["https://evil.example/reset", reset] })],
        itron,
      )?.link,
    ).toBe(reset);
    expect(
      pickVerification(
        [email({ text, links: ["https://evil.example/reset"] })],
        itron,
      ),
    ).toBeNull();
  });
});

it("a .co.in site's link isn't any other .co.in site's", () => {
  const acme = { host: "careers.acme.co.in", employer: "Acme" };
  const from = "Acme <jobs@acme.co.in>";
  const pick = (link: string) =>
    pickVerification([email({ from, links: [link] })], acme)?.link;
  expect(pick("https://other.co.in/verify")).toBeUndefined();
  expect(pick("https://id.acme.co.in/verify")).toBe(
    "https://id.acme.co.in/verify",
  );
});

it("linksIn reads nested HTML parts", () => {
  const data = Buffer.from(
    '<a href="https://a.example/verify?a=1&amp;b=2">x</a>',
  ).toString("base64url");
  expect(
    linksIn({
      mimeType: "multipart/mixed",
      parts: [{ mimeType: "text/html", body: { data } }],
    }),
  ).toEqual(["https://a.example/verify?a=1&b=2"]);
});

it("linksIn reads a link only written out as text (Workday's activation link)", () => {
  const link =
    "https://acme.wd108.myworkdayjobs.com/careers/activate/abc123/?redirect=%2Fjob&x=1";
  const data = Buffer.from(
    `<p>Click this link to confirm your email address<br/>${link.replace("&", "&amp;")}</p><p>The link will expire.</p>`,
  ).toString("base64url");
  const links = linksIn({
    mimeType: "multipart/mixed",
    parts: [{ mimeType: "text/html", body: { data } }],
  });
  expect(links).toEqual([link]);
  expect(
    pickVerification(
      [
        email({
          from: "Acme <people@acme.com>",
          text: "Click this link to confirm your email address",
          links,
        }),
      ],
      { host: "acme.wd108.myworkdayjobs.com", employer: "Acme" },
    ),
  ).toEqual({ code: null, link });
});

describe("JOIN's link to finish an application", () => {
  const join = { host: "join.com", employer: "CONROO GmbH" };
  const text =
    "Complete your application Your application is almost complete but it will not be submitted until you finalize it by clicking on the button and filling out the form. Complete application";
  const decoys = [
    "https://join.com/imprint",
    "https://join.com/terms/",
    "https://et.join.com/track/click/31117411/join.com?p=abc",
  ];

  it("takes the sign-in link of the first email and of a reminder", () => {
    for (const link of [
      "https://join.com/auth/candidates/123456789/0a1b2c3d4e5f60718293a4b5c6d7e8f9?applicationId=56598341",
      "https://join.com/auth/candidates/complete-application/c3a6dfe4c0280c969c0a2bab3fd64be2?applicationId=56598341",
    ]) {
      const mail = email({
        from: "noreply@join.com",
        subject: "Reminder: Complete your application to CONROO GmbH",
        text,
        links: [...decoys.slice(0, 1), link, ...decoys.slice(1)],
      });
      expect(pickVerification([mail], join)).toEqual({ code: null, link });
    }
  });

  it("takes no link of an email that asks nothing of you", () => {
    const mail = email({
      from: "noreply@join.com",
      subject: "New jobs for you",
      text: "Jobs you may like",
      links: ["https://join.com/auth/candidates/123/abc", ...decoys],
    });
    expect(pickVerification([mail], join)).toBeNull();
  });

  it("still takes a plain confirmation link, as before", () => {
    const link =
      "https://join.com/auth/candidates/verify-account?loginToken=abc&applicationId=1";
    const mail = email({
      from: "noreply@join.com",
      subject: "Verify your account to finalise your application to hurra.com",
      text: "Please confirm your email address to finalise your application",
      links: [link, ...decoys],
    });
    expect(pickVerification([mail], join)?.link).toBe(link);
  });
});
