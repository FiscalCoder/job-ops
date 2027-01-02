import type { ApplyClient } from "../../src/lib/api";
import { shareLogin, siteOf } from "../../src/unattended/shared-login";

/** Settings → "Sign-ins for auto-apply": share the sign-in of the site you're on, or remove one. */
export function setUpLoginsCard(client: () => ApplyClient | null) {
  const $ = (id: string) => document.getElementById(id) as HTMLElement;
  const share = $("login-share") as HTMLButtonElement;
  const note = $("login-note");
  let host: string | null = null;

  const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

  async function showTab() {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    host = siteOf(tab?.url ?? tab?.pendingUrl);
    share.disabled = !host;
    share.textContent = host ? `Share my sign-in on ${host}` : "Open the site you signed in to";
  }

  async function refresh() {
    const api = client();
    if (!api) return;
    await showTab();
    const logins = await api.siteLogins();
    $("logins-count").textContent = logins.length ? String(logins.length) : "";
    $("logins").replaceChildren(
      ...logins.map((login) => {
        const row = document.createElement("li");
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "link";
        remove.textContent = "Remove";
        remove.setAttribute("aria-label", `Remove the sign-in for ${login.host}`);
        remove.addEventListener("click", () => void act(() => api.removeSiteLogin(login.host), `Removed ${login.host}`));
        const ends = !login.until
          ? "the site gives no end date"
          : Date.parse(login.until) < Date.now()
            ? "ended: sign in and share again"
            : `lasts up to ${day(login.until)}`;
        row.append(`${login.host}: shared ${day(login.savedAt)}, ${ends} `, remove);
        return row;
      }),
    );
  }

  async function act(what: () => Promise<unknown>, done: string) {
    share.disabled = true;
    try {
      await what();
      note.className = "ok";
      note.textContent = done;
      await refresh();
    } catch (error) {
      note.className = "error";
      note.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      share.disabled = !host;
    }
  }

  share.addEventListener("click", () => {
    const api = client();
    const site = host;
    if (api && site) void act(() => shareLogin(api, site), `Shared. Auto-apply uses your ${site} sign-in from its next run`);
  });
  $("logins-card").addEventListener("toggle", () => void refresh().catch(() => {}));
  chrome.tabs.onActivated.addListener(() => void showTab());
  chrome.tabs.onUpdated.addListener((_id, change) => {
    if (change.url) void showTab();
  });
}
