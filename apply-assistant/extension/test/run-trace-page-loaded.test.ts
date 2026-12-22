import { describe, expect, it } from "vitest";
import { watchPage } from "../src/fill/run-trace";

/**
 * "Page is now …" is written for every change of the main frame's address, a reload or only a
 * change of its history (pushState). After a cookie banner was refused, a page told it twice and
 * what had been attached before seemed gone, but the trace couldn't say whether the page had really
 * loaded again. A new document (whose fields start again empty) is now said on its own.
 */

type Listener = (arg?: unknown) => void;

const fakePage = () => {
  const listeners = new Map<string, Set<Listener>>();
  const main = { url: () => "https://jobs.example.com/apply?token=secret" };
  const page = {
    url: () => main.url(),
    mainFrame: () => main,
    on: (name: string, fn: Listener) => {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name)?.add(fn);
      return page;
    },
    off: (name: string, fn: Listener) => {
      listeners.get(name)?.delete(fn);
      return page;
    },
  };
  const emit = (name: string, arg?: unknown) => {
    for (const fn of listeners.get(name) ?? []) fn(arg);
  };
  return { page, main, emit };
};

const recorderOf = () => {
  const events: { kind: string; message: string; source?: string }[] = [];
  const recorder = {
    event: (kind: string, message: string, options?: { source?: string }) => {
      events.push({ kind, message, source: options?.source });
    },
  };
  return { recorder, events };
};

describe("watchPage: a page loaded anew", () => {
  it("says when the page loads a new document, without its query", () => {
    const { page, main, emit } = fakePage();
    const { recorder, events } = recorderOf();
    watchPage(page as never, recorder as never);
    emit("framenavigated", main);
    emit("domcontentloaded");
    expect(events.map((e) => e.kind)).toEqual(["navigation", "page-loaded"]);
    expect(events[1]?.source).toBe("page");
    expect(events[1]?.message).toContain("https://jobs.example.com/apply");
    expect(events[1]?.message).not.toContain("secret");
  });

  it("a change of the page's history alone still says only where it is", () => {
    const { page, main, emit } = fakePage();
    const { recorder, events } = recorderOf();
    watchPage(page as never, recorder as never);
    emit("framenavigated", main);
    expect(events.map((e) => e.kind)).toEqual(["navigation"]);
  });

  it("stops saying it once the run stops watching", () => {
    const { page, emit } = fakePage();
    const { recorder, events } = recorderOf();
    const stop = watchPage(page as never, recorder as never);
    stop();
    emit("domcontentloaded");
    expect(events).toEqual([]);
  });
});
