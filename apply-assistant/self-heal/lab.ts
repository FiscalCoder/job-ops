import { spawn } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import path from "node:path";
import { createInterface } from "node:readline";

/**
 * The lab: where Claude runs commands. It's a second container with the code, the tests, a browser
 * and the masked recordings, and with no internet, no login and no way back to the code being
 * published. `serveLab` runs there; `labTool` runs next to Claude and passes one tool on to it.
 */

const SOCKET = process.env.HEAL_LAB ?? "/lab/lab.sock";
const HEAD_CHARS = 6_000;
const TAIL_CHARS = 18_000;
const HISTORY_CHARS = 3_000;
const DEFAULT_MINUTES = 5;
export const MAX_MINUTES = 20;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
/** Copied from Claude's files before every command. */
const PARTS = ["auto-apply", "server/src", "server/test", "server/public", "extension/src", "extension/entrypoints", "extension/test", "extension/e2e", "extension/public"];

export interface LabRequest {
  readonly command: string;
  readonly minutes?: number;
  /** A picture the command made, to look at. */
  readonly image?: string;
}
export interface LabReply {
  readonly text: string;
  readonly image?: string;
}

/** The start (the first error) and the end (the totals); the middle is in the file. */
export const shortened = (text: string, file: string): string =>
  text.length <= HEAD_CHARS + TAIL_CHARS
    ? text
    : `${text.slice(0, HEAD_CHARS)}\n\n[… ${text.length - HEAD_CHARS - TAIL_CHARS} characters left out, all of it is in ${file} …]\n\n${text.slice(-TAIL_CHARS)}`;

function copyWork(work: string, tools: string): void {
  const from = path.join(work, "apply-assistant");
  const to = path.join(tools, "apply-assistant");
  for (const part of PARTS) {
    rmSync(path.join(to, part), { recursive: true, force: true });
    if (existsSync(path.join(from, part))) cpSync(path.join(from, part), path.join(to, part), { recursive: true });
  }
  for (const folder of ["", "extension"])
    for (const file of readdirSync(path.join(from, folder), { withFileTypes: true }))
      if (file.isFile()) cpSync(path.join(from, folder, file.name), path.join(to, folder, file.name));
}

/** Once: the rest of the repository too, which some of the code uses. */
function copyAll(work: string, tools: string): void {
  cpSync(work, tools, { recursive: true, filter: (from) => !/[\\/](\.git|node_modules|\.output|docs-site)$/.test(from) });
}

let runs = 0;
export function runInLab(request: LabRequest, work: string, tools: string, logs = "/tmp"): Promise<LabReply> {
  copyWork(work, tools);
  const log = path.join(logs, `run-${++runs}.log`);
  const minutes = Math.min(MAX_MINUTES, Math.max(1, request.minutes ?? DEFAULT_MINUTES));
  return new Promise((resolve) => {
    const child = spawn("bash", ["-c", request.command], {
      cwd: path.join(tools, "apply-assistant"),
      // Its own group, so a browser it started ends with it.
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH, HOME: "/tmp", CI: "1", PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH },
    });
    let output = "";
    let late = false;
    const add = (chunk: Buffer) => {
      if (output.length < 20_000_000) output += chunk.toString("utf8");
    };
    const stop = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => {
      late = true;
      stop();
    }, minutes * 60_000);
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    child.on("error", (error) => add(Buffer.from(String(error))));
    child.on("close", (code) => {
      clearTimeout(timer);
      stop();
      writeFileSync(log, output);
      const end = late ? `stopped after ${minutes} minutes` : `exit ${code}`;
      const picture = request.image && existsSync(request.image) ? readFileSync(request.image) : null;
      const image = picture && picture.length <= MAX_IMAGE_BYTES ? picture.toString("base64") : undefined;
      const missing = request.image && !image ? `\n(no picture under 3 MB at ${request.image})` : "";
      resolve({ text: `${end}\n${shortened(output, log)}${missing}`, ...(image ? { image } : {}) });
    });
  });
}

/** One command at a time, in order. */
export function serveLab(work: string, tools: string, socket = SOCKET) {
  mkdirSync(path.dirname(socket), { recursive: true });
  rmSync(socket, { force: true });
  copyAll(work, tools);
  // Kept until the next round, to see afterwards how a cause was proved.
  const history = path.join(path.dirname(socket), "commands.log");
  let queue: Promise<unknown> = Promise.resolve();
  return createServer((client) => {
    client.on("error", () => undefined);
    createInterface({ input: client }).once("line", (line) => {
      queue = queue
        .then(async () => {
          const request = JSON.parse(line) as LabRequest;
          const reply = await runInLab(request, work, tools);
          appendFileSync(history, `$ ${request.command}\n${reply.text.slice(0, HISTORY_CHARS)}\n\n`);
          return reply;
        })
        .catch((error: unknown) => ({ text: `The lab failed: ${String(error)}` }))
        .then((reply) => client.end(`${JSON.stringify(reply)}\n`));
    });
  }).listen(socket);
}

export const askLab = (request: LabRequest, socket = SOCKET): Promise<LabReply> =>
  new Promise((resolve, reject) => {
    const client = createConnection(socket, () => client.write(`${JSON.stringify(request)}\n`));
    let text = "";
    client.on("data", (chunk) => {
      text += chunk.toString("utf8");
    });
    client.on("error", reject);
    client.on("end", () => {
      try {
        resolve(JSON.parse(text) as LabReply);
      } catch {
        reject(new Error("The lab went away"));
      }
    });
  });

const TOOL = {
  name: "run",
  description: `Runs a bash command in the lab: a machine with the code as you have it now (copied fresh before each command to the current folder, apply-assistant/), its dependencies, Node, Chromium and the recordings in /evidence. No internet. Files it makes stay in the lab (use /tmp for scripts); to change the code, use Edit and Write. Long output is shortened; the whole of it is kept in the file named.`,
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string", description: "The bash command" },
      minutes: { type: "number", description: `Stop it after this long (default ${DEFAULT_MINUTES}, at most ${MAX_MINUTES})` },
      image: { type: "string", description: "A .png the command writes, to look at it" },
    },
    required: ["command"],
  },
} as const;

interface Message {
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: { readonly protocolVersion?: string; readonly name?: string; readonly arguments?: Partial<LabRequest> };
}

/** The answer to one message of Claude's tool protocol (MCP); null when it wants none. */
export async function answer(message: Message, ask: (request: LabRequest) => Promise<LabReply> = askLab): Promise<object | null> {
  const { id, method, params } = message;
  if (id === undefined) return null;
  const reply = (result: object) => ({ jsonrpc: "2.0", id, result });
  if (method === "initialize")
    return reply({ protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "lab", version: "1" } });
  if (method === "tools/list") return reply({ tools: [TOOL] });
  if (method === "ping") return reply({});
  if (method !== "tools/call") return { jsonrpc: "2.0", id, error: { code: -32601, message: `Unknown method ${method}` } };
  const { command, minutes, image } = params?.arguments ?? {};
  if (params?.name !== TOOL.name || typeof command !== "string" || !command.trim())
    return reply({ isError: true, content: [{ type: "text", text: "A command is needed" }] });
  try {
    const done = await ask({ command, ...(typeof minutes === "number" ? { minutes } : {}), ...(typeof image === "string" ? { image } : {}) });
    return reply({
      content: [
        { type: "text", text: done.text },
        ...(done.image ? [{ type: "image", data: done.image, mimeType: "image/png" }] : []),
      ],
    });
  } catch (error) {
    return reply({ isError: true, content: [{ type: "text", text: `The lab can't be reached: ${String(error)}` }] });
  }
}

export function labTool(): void {
  createInterface({ input: process.stdin }).on("line", (line) => {
    if (!line.trim()) return;
    void answer(JSON.parse(line) as Message).then((reply) => {
      if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
    });
  });
}
