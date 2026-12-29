import type { Page } from "puppeteer-core/lib/puppeteer/puppeteer-core-browser.js";
import { SENSITIVE } from "./gate";

/** A question whose OK would undo the application, or throw away what's filled in. */
export const UNDOES = /delete|remove|withdraw|discard|cancel|start (over|again)|lose|lost|overwrite|replace|log ?out|sign ?out/i;

/** OK or Cancel in a browser pop-up, with nobody there to answer. OK promises nothing that's yours to say. */
export const okToDialog = (type: string, message: string): boolean =>
  type === "alert" || type === "beforeunload" || (type === "confirm" && !UNDOES.test(message) && !SENSITIVE.test(message));

/** Answers the browser's own pop-ups (alert, confirm…): an open one freezes the page until somebody does. */
export function answerDialogs(page: Page, said: (what: string) => void): void {
  page.on("dialog", (dialog) => {
    const ok = okToDialog(dialog.type(), dialog.message());
    said(`The page showed a pop-up (${dialog.type()}): "${dialog.message().slice(0, 200)}" → ${ok ? "OK" : "Cancel"}`);
    void (ok ? dialog.accept() : dialog.dismiss()).catch((error: unknown) => said(`The pop-up couldn't be closed: ${String(error).slice(0, 120)}`));
  });
}
