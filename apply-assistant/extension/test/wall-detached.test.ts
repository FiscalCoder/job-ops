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

  it("still reports any other error", async () => {
    const main = { url: () => "https://acme.example/login", childFrames: () => [], evaluate: async () => SIGNIN, $$: async () => { throw new Error("boom"); } };
    const api = { account: async () => ({ host: "acme.example", email: "a@example.com", password: "x", ready: true }) } as unknown as WallApi;
    await expect(passWall({ mainFrame: () => main } as never, api, { since: new Date(), stopped: () => false, timing: { settleMs: 40, mailPollMs: 1, mailWaitMs: 1 } })).rejects.toThrow("boom");
  });
});
