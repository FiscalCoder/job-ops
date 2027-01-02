import { describe, expect, it } from "vitest";
import { passWall, type WallApi } from "../src/unattended/wall";

const SIGNIN = { kind: "signin", fingerprint: "signin", message: "", captcha: false, sms: false, verify: false, signingIn: false, toSignup: false, toSignin: false };
const JOB = { ...SIGNIN, kind: null, fingerprint: "job" };

describe("a sign-in page that is replaced while it's being answered", () => {
  it.each(["Attempted to use detached Frame 'A1'.", "Node is either not clickable or not an Element"])("looks at the new page instead of giving up: %s", async (said) => {
    let gone = false;
    let ready = 0;
    const main = {
      url: () => "https://acme.example/login",
      childFrames: () => [],
      evaluate: async () => (gone ? JOB : SIGNIN),
      $$: async () => {
        gone = true;
        throw new Error(said);
      },
    };
    const api = {
      account: async () => ({ host: "acme.example", email: "a@example.com", password: "x", ready: true }),
      accountReady: async () => ready++,
      note: () => {},
    } as unknown as WallApi;
    const result = await passWall({ mainFrame: () => main } as never, api, {
      since: new Date(),
      stopped: () => false,
      timing: { settleMs: 40, mailPollMs: 1, mailWaitMs: 1 },
    });
    expect(result.kind).not.toBe("held");
  });

  it("a code being checked isn't asked for again", async () => {
    const CODE = { ...SIGNIN, kind: "code", message: "" };
    let looks = 0;
    const box = { click: async () => {}, evaluate: async () => false };
    // Its page redraws a little while it checks, then goes on.
    const main = { url: () => "https://acme.example/code", childFrames: () => [], $$: async () => [box], evaluate: async () => (looks++ < 5 ? { ...CODE, fingerprint: `code${looks}` } : JOB) };
    const keyboard = { down: async () => {}, up: async () => {}, press: async () => {}, type: async () => {} };
    let asked = 0;
    const api = { verification: async () => (asked++, { code: "481920", link: null }), accountReady: async () => {}, note: () => {} } as unknown as WallApi;
    const result = await passWall({ mainFrame: () => main, keyboard } as never, api, { since: new Date(), stopped: () => false, timing: { settleMs: 200, mailPollMs: 1, mailWaitMs: 1 } });
    expect([result.kind, asked]).toEqual(["passed", 1]);
  });

  it("a code's page that stays a while after taking the code: goes on once it's gone, no other code waited for", async () => {
    const CODE = { ...SIGNIN, kind: "code", message: "", fingerprint: "code" };
    let looks = 0;
    const box = { click: async () => {}, evaluate: async () => false };
    // Oracle: the code's window still shows over the form after the code was taken, then goes.
    const main = { url: () => "https://acme.example/code", childFrames: () => [], $$: async () => [box], evaluate: async () => (looks++ < 30 ? CODE : JOB) };
    const keyboard = { down: async () => {}, up: async () => {}, press: async () => {}, type: async () => {} };
    const api = { verification: async () => ({ code: "481920", link: null }), accountReady: async () => {}, note: () => {} } as unknown as WallApi;
    const result = await passWall({ mainFrame: () => main, keyboard } as never, api, { since: new Date(), stopped: () => false, timing: { settleMs: 40, mailPollMs: 1, mailWaitMs: 5_000 } });
    expect(result.kind).toBe("passed");
  });

  it("chooses your country, exactly, where a site asks before the sign-up", async () => {
    let step = 0;
    const clicked: string[] = [];
    const option = (words: string) => ({ click: async () => void clicked.push(words), evaluate: async (fn: (o: unknown, want: string) => unknown, want: string) => fn({ textContent: words }, want) });
    const box = { click: async () => {}, evaluate: async () => false };
    const go = { click: async () => void step++ };
    const main = {
      url: () => "https://acme.example/apply", childFrames: () => [],
      evaluate: async () => (step ? JOB : { ...SIGNIN, kind: "country", message: "Sign up here" }),
      $$: async (s: string) => (/option/.test(s) ? [option("British Indian Ocean Territory"), option("India")] : /country/.test(s) ? [box] : /submit/.test(s) ? [go] : []),
    };
    const keyboard = { down: async () => {}, up: async () => {}, press: async () => {}, type: async () => {} };
    const api = { account: async () => ({ host: "acme.example", email: "a@example.com", password: "x", ready: false, country: "India" }), accountReady: async () => { throw new Error("no account was made"); }, note: () => {} } as unknown as WallApi;
    const result = await passWall({ mainFrame: () => main, keyboard } as never, api, { since: new Date(), stopped: () => false, timing: { settleMs: 40, mailPollMs: 1, mailWaitMs: 1 } });
    expect([result.kind, clicked, step]).toEqual(["passed", ["India"], 1]);
  });

  it("still reports any other error", async () => {
    const main = { url: () => "https://acme.example/login", childFrames: () => [], evaluate: async () => SIGNIN, $$: async () => { throw new Error("boom"); } };
    const api = { account: async () => ({ host: "acme.example", email: "a@example.com", password: "x", ready: true }) } as unknown as WallApi;
    await expect(passWall({ mainFrame: () => main } as never, api, { since: new Date(), stopped: () => false, timing: { settleMs: 40, mailPollMs: 1, mailWaitMs: 1 } })).rejects.toThrow("boom");
  });
});
