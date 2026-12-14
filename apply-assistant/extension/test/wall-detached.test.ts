import { describe, expect, it } from "vitest";
import { passWall, type WallApi } from "../src/unattended/wall";

const SIGNIN = { kind: "signin", fingerprint: "signin", message: "", captcha: false, sms: false, verify: false, signingIn: false, toSignup: false, toSignin: false };
const JOB = { ...SIGNIN, kind: null, fingerprint: "job" };

describe("a sign-in page that is replaced while it's being answered", () => {
  it("looks at the new page instead of giving up", async () => {
    let gone = false;
    let ready = 0;
    const main = {
      url: () => "https://acme.example/login",
      childFrames: () => [],
      evaluate: async () => (gone ? JOB : SIGNIN),
      $$: async () => {
        gone = true;
        throw new Error("Attempted to use detached Frame 'A1'.");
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

  it("still reports any other error", async () => {
    const main = { url: () => "https://acme.example/login", childFrames: () => [], evaluate: async () => SIGNIN, $$: async () => { throw new Error("boom"); } };
    const api = { account: async () => ({ host: "acme.example", email: "a@example.com", password: "x", ready: true }) } as unknown as WallApi;
    await expect(passWall({ mainFrame: () => main } as never, api, { since: new Date(), stopped: () => false, timing: { settleMs: 40, mailPollMs: 1, mailWaitMs: 1 } })).rejects.toThrow("boom");
  });
});
