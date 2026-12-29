import { describe, expect, it } from "vitest";
import { GenericDriver } from "../src/fill/generic-driver";
import { watchUpload } from "../src/fill/trusted";

/**
 * A site sends the resume to its own upload address the moment it goes in (an application in a
 * dialog). When that address refuses it (401), the attach is no success: the file isn't in.
 */

type Listener = (arg: unknown) => void;
class FakePage {
  readonly listeners = new Map<string, Set<Listener>>();
  on(kind: string, fn: Listener) {
    this.listeners.set(kind, (this.listeners.get(kind) ?? new Set()).add(fn));
  }
  off(kind: string, fn: Listener) {
    this.listeners.get(kind)?.delete(fn);
  }
  emit(kind: string, arg: unknown) {
    for (const fn of this.listeners.get(kind) ?? []) fn(arg);
  }
  count = () => [...this.listeners.values()].reduce((n, set) => n + set.size, 0);
}

/** A request the page sends; `answer` is its HTTP status or a network error's text. */
type Sent = { url: string; method?: string; contentType?: string; answer?: number | string };

/** The page's scripts send these once the file is in, a moment later, as a browser would. */
function send(page: FakePage, all: readonly Sent[]) {
  setTimeout(() => {
    for (const sent of all) {
      const req = {
        url: () => sent.url,
        method: () => sent.method ?? "POST",
        resourceType: () => "xhr",
        headers: () => (sent.contentType ? { "content-type": sent.contentType } : {}),
        postData: () => undefined,
        failure: () => (typeof sent.answer === "string" ? { errorText: sent.answer } : null),
      };
      page.emit("request", req);
      if (sent.answer === undefined) continue;
      setTimeout(() => {
        if (typeof sent.answer === "string") page.emit("requestfailed", req);
        else page.emit("response", { request: () => req, status: () => sent.answer, url: () => sent.url });
      }, 150);
    }
  }, 50);
}

const UPLOAD = { url: "https://jobs.example.com/api/upload?token=secret", contentType: "multipart/form-data; boundary=x" };
const RESUME = { base64: btoa("%PDF-1.4"), name: "Ada_Lovelace_Resume.pdf" };
type Outcome = { ok: boolean; reason?: string; result?: string };

/** A generic driver on a fake page whose upload box lists the file's name even when refused. */
function driverOn(page: FakePage, answers: Array<readonly Sent[]>) {
  const frame = {
    $eval: async (sel: string) => (sel.includes("#cv") ? "file" : null),
    $: async () => null,
    // attachFile's call (selector, file, name): the file goes in, then the page sends it.
    evaluate: async (_fn: unknown, ...args: unknown[]) => {
      if (args[2] !== RESUME.name) return true;
      send(page, answers.shift() ?? []);
      return RESUME.name;
    },
  };
  return Object.assign(Object.create(GenericDriver.prototype), {
    page,
    frame,
    doneOnPage: new Set<string>(),
    hasFile: async () => true,
    pageKey: (s: string) => s,
  }) as unknown as Pick<GenericDriver, "fill"> & { attachFile(sel: string, resume: typeof RESUME): Promise<Outcome> };
}
const attach = (page: FakePage, sent: readonly Sent[]) => driverOn(page, [sent]).attachFile("#cv", RESUME);

describe("a resume upload the site refuses", () => {
  it("fails the attach with what the site answered, never the address's query", async () => {
    const page = new FakePage();
    const outcome = await attach(page, [{ ...UPLOAD, answer: 401 }]);
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toContain("401 from https://jobs.example.com/api/upload");
    expect(outcome.reason).not.toContain("secret");
    expect(page.count()).toBe(0);
  });

  it("an upload the site accepts, a tracker's error, a page read or nothing sent: attached as before", async () => {
    const attached = { ok: true, result: `attached ${RESUME.name}` };
    expect(await attach(new FakePage(), [{ ...UPLOAD, answer: 200 }])).toEqual(attached);
    const tracker = { url: "https://www.example.com/li/track", contentType: "application/json", answer: 400 };
    const read = { url: "https://jobs.example.com/api/files", method: "GET", answer: 404 };
    expect(await attach(new FakePage(), [tracker, read])).toEqual(attached);
    expect(await attach(new FakePage(), [])).toEqual(attached);
  });

  it("an upload whose connection failed is refused too; one the page cancelled isn't", async () => {
    const put = { url: "https://files.example.com/put", method: "PUT", contentType: "application/pdf" };
    const reset = await attach(new FakePage(), [{ ...put, answer: "net::ERR_CONNECTION_RESET" }]);
    expect(reset.reason).toContain("net::ERR_CONNECTION_RESET at https://files.example.com/put");
    expect((await attach(new FakePage(), [{ ...UPLOAD, answer: "net::ERR_ABORTED" }])).ok).toBe(true);
  });

  it("an upload still going when the wait ends counts as in; a page that can't be watched never refuses", async () => {
    const page = new FakePage();
    const upload = watchUpload(page as never, RESUME.name, 300, 300);
    send(page, [{ ...UPLOAD }]);
    expect(await upload.refused()).toBeNull();
    expect(page.count()).toBe(0);
    expect(await watchUpload(undefined, RESUME.name, 50, 50).refused()).toBeNull();
  });

  it("the generic filler attaches it again after a refusal, though the box still shows the name", async () => {
    const driver = driverOn(new FakePage(), [[{ ...UPLOAD, answer: 401 }], [{ ...UPLOAD, answer: 200 }]]);
    const entry = { ref: "#cv", label: "Resume", type: "file", required: true, status: "fill", value: "resume" } as never;
    // Before any refusal, a name shown beside the box means it's in (unchanged).
    expect(await driver.fill(entry, "resume", RESUME)).toEqual({ ok: true, result: "already attached" });
    expect((await driver.attachFile("#cv", RESUME)).ok).toBe(false);
    expect(await driver.fill(entry, "resume", RESUME)).toEqual({ ok: true, result: `attached ${RESUME.name}` });
  }, 20_000);
});
