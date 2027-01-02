import { fileURLToPath } from "node:url";
import { defineConfig } from "wxt";

/**
 * Apply Copilot. Talks to your apply-assistant server and does every third-party lookup from
 * this browser (your IP), never from the server.
 */
const NODE_ONLY = fileURLToPath(
  new URL("./src/stubs/node-only.ts", import.meta.url),
);

export default defineConfig({
  manifest: ({ mode }) => ({
    name: "Apply Copilot",
    description:
      "Job-board lookups (Greenhouse, Ashby, Lever), LinkedIn apply-link capture and supervised applying for your Job Ops queue.",
    // debugger: trusted typing/clicking on the form (React forms ignore synthetic input).
    // webNavigation: tab addresses only, to follow the tab LinkedIn's Apply button opens.
    // scripting: the apply kit fills the field you selected (allowed sites only, never LinkedIn).
    // downloads: the kit saves the tailored resume to Downloads/JobOps/... for upload dialogs.
    // cookies: "Share my sign-in" for auto-apply, only on a site you allow for it.
    // clipboardWrite: the kit copies answers and the resume's path.
    permissions: [
      "storage",
      "alarms",
      "sidePanel",
      "debugger",
      "webNavigation",
      "scripting",
      "downloads",
      "clipboardWrite",
      "cookies",
    ],
    host_permissions: [
      "https://apply.hueint.com/*",
      "https://boards-api.greenhouse.io/*",
      "https://job-boards.greenhouse.io/*",
      "https://job-boards.eu.greenhouse.io/*",
      "https://boards.greenhouse.io/*",
      "https://grnh.se/*",
      // freehire's click-through links, followed to the real posting.
      "https://freehire.me/*",
      "https://api.ashbyhq.com/*",
      "https://jobs.ashbyhq.com/*",
      "https://api.lever.co/*",
      "https://jobs.lever.co/*",
      "https://api.eu.lever.co/*",
      "https://jobs.eu.lever.co/*",
      // Workday applications (filled page by page in the tab you're on).
      "https://*.myworkdayjobs.com/*",
      "https://*.myworkdaysite.com/*",
      "https://autocomplete.clearbit.com/*",
      // The server's own browser (auto-apply/Dockerfile): nobody is there to allow sites.
      ...(mode === "server" ? ["<all_urls>"] : []),
    ],
    // All sites, asked for once from the side panel: company careers pages (embedded Greenhouse
    // boards), filling by click, and recording manual applications with screenshots.
    optional_host_permissions: ["<all_urls>"],
    action: { default_title: "Apply Copilot" },
    side_panel: { default_path: "sidepanel.html" },
  }),
  vite: () => ({
    resolve: {
      alias: [
        // puppeteer-core lazily imports its Node launcher; never used when attaching to a tab.
        { find: "@puppeteer/browsers", replacement: NODE_ONLY },
        {
          find: /^\.\.\/node\/(LaunchOptions|NodeWebSocketTransport)\.js$/,
          replacement: NODE_ONLY,
        },
        // Upstream Job Ops package, imported read-only (no copy, no edits).
        {
          find: "@career-boards/greenhouse",
          replacement: fileURLToPath(
            new URL(
              "../../career-boards/greenhouse/src/index.ts",
              import.meta.url,
            ),
          ),
        },
      ],
    },
  }),
});
