// The phone's script (main.ts) as one file Violentmonkey installs: node src/phone/build.mjs <out.user.js> [server]
import { build } from "esbuild";

const [out = ".output/phone.user.js", server = "https://apply.hueint.com"] = process.argv.slice(2);
const stamp = new Date().toISOString().replace(/\D/g, "");
await build({
  entryPoints: [new URL("main.ts", import.meta.url).pathname.replace(/^\/(\w:)/, "$1")],
  outfile: out,
  bundle: true,
  format: "iife",
  target: "firefox128",
  charset: "utf8",
  define: { __SERVER__: JSON.stringify(server) },
  banner: {
    js: `// ==UserScript==
// @name        Apply Copilot (phone)
// @namespace   ${server}
// @version     1.${stamp.slice(0, 8)}.${Number(stamp.slice(8, 14))}
// @description Fills application forms with your saved answers and tailored resume. You press Submit.
// @downloadURL ${server}/phone.user.js
// @updateURL   ${server}/phone.user.js
// @match       https://*/*
// @exclude-match https://accounts.google.com/*
// @exclude-match https://login.microsoftonline.com/*
// @exclude-match https://login.live.com/*
// @exclude-match https://idmsa.apple.com/*
// @exclude-match https://login.ibm.com/*
// @exclude-match https://*.linkedin.com/*
// @exclude-match https://*.indeed.com/*
// @exclude-match https://*.naukri.com/*
// @grant       GM_getValue
// @grant       GM_setValue
// @grant       GM_xmlhttpRequest
// @connect     ${new URL(server).hostname}
// @inject-into content
// @run-at      document-idle
// @noframes
// ==/UserScript==`,
  },
});
