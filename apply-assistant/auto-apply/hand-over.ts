import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Browser, Page } from "puppeteer-core";

/**
 * A stuck form stays open for you: this browser's screen, opened from your phone over Tailscale.
 * You put the field right and go on; the extension fills the pages after it, and Submit is yours.
 * auto-apply.sh starts the next round beside it (at most two wait).
 */

export const WAIT_MS = Number(process.env.WAIT_MINUTES ?? 120) * 60_000;
const LOOK_MS = 2_000;
const BYE_MS = 15_000;

/** The screen as a web page on this container's own port; its address, with a password of its own. */
function showScreen(slot: string, host: string): string {
  const password = randomBytes(4).toString("hex");
  const vnc = `59${90 + Number(slot)}`;
  const web = `60${90 + Number(slot)}`;
  const run = (command: string, args: readonly string[]) => spawn(command, args, { stdio: "ignore" }).on("error", (e) => process.stdout.write(`${command}: ${e.message}\n`));
  run("openbox", []);
  run("sh", ["-c", `x11vnc -storepasswd "$0" /tmp/vncpass && exec x11vnc -rfbport ${vnc} -localhost -rfbauth /tmp/vncpass -forever -shared -noxdamage`, password]);
  run("websockify", ["--web", "/usr/share/novnc", web, `localhost:${vnc}`]);
  return `http://${host}:${web}/vnc.html?autoconnect=1&resize=scale&reconnect=1&password=${password}`;
}

const say = async (browser: Browser, title: string, text: string): Promise<void> => {
  const page = await browser.newPage();
  await page.setContent(`<body style="font:40px sans-serif;text-align:center;padding-top:20vh"><h1>${title}</h1><p>${text}</p>`);
  await page.bringToFront();
  await sleep(BYE_MS);
};

/** Waits until you sent it, closed it, or two hours passed. `ended`: the extension's run is over. */
export async function waitForYou(
  browser: Browser,
  options: { slot: string; host: string; ready: (link: string) => void; ended: () => Promise<boolean>; sent: () => Promise<boolean> },
): Promise<"sent" | "closed"> {
  const form: Page | undefined = (await browser.pages()).filter((p) => /^https?:/.test(p.url())).at(-1);
  if (!form) return "closed";
  await form.bringToFront();
  options.ready(showScreen(options.slot, options.host));
  for (const until = Date.now() + WAIT_MS; Date.now() < until && browser.connected; await sleep(LOOK_MS)) {
    if (!(await options.ended())) continue;
    if (!(await options.sent())) break;
    await say(browser, "Sent ✓", "Marked as applied. You can close this page.").catch(() => {});
    return "sent";
  }
  return "closed";
}
