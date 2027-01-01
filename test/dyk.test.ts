import { afterAll, afterEach, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

// What npm ships, on Node.js. TEST_RUNTIME=bun runs it on Bun, and DYK_ENTRY another build, such as the source.
const runtime = Bun.which(process.env.TEST_RUNTIME ?? "node")!;
const dyk = join(import.meta.dir, "..", process.env.DYK_ENTRY ?? "dist/dyk.js");
let work: string;

setDefaultTimeout(120_000);

const started: { stop: () => Promise<unknown>; pids: string }[] = [];
afterEach(async () => {
  for (const { stop, pids } of started.splice(0)) {
    await stop();
    const group = existsSync(pids) && /^\d+/.exec(readFileSync(pids, "utf8"))?.[0];
    try {
      if (group) process.kill(-Number(group), "SIGKILL");
    } catch {}
  }
});

beforeAll(() => {
  execFileSync("bun", ["run", "build"], { cwd: join(import.meta.dir, ".."), stdio: "pipe" });
  work = mkdtempSync(join(tmpdir(), "dyk-test-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

const AGENTS = { codex: "Codex", claude: "Claude Code", grok: "Grok Build", pi: "pi", omp: "omp", agy: "Antigravity CLI", opencode: "OpenCode" } as const;
type Agent = keyof typeof AGENTS;
const ALL = Object.keys(AGENTS) as Agent[];
const BOTH: Agent[] = ["codex", "claude"];

// Each run takes the next line of plan.json: what to answer, or how to misbehave.
const FAKE_AGENT = `#!${process.execPath}
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { basename, dirname, join } from "node:path";
const agent = basename(process.argv[1]);
const dir = process.env.FAKE_DIR;
let run = 0;
while (existsSync(dir + "/run-" + run + ".json")) run++;
const args = process.argv.slice(2);
const input = await Bun.stdin.text();
const stdin = agent === "agy" ? JSON.parse(input).message.content : input;
const value = (flag) => args[args.indexOf(flag) + 1];
const commits = stdin.match(/Read (.*commits\\.json):/)[1];
const collection = JSON.parse(readFileSync(commits));
const changes = Object.fromEntries(collection.commits.map(({ sha }) => [sha, readFileSync(join(dirname(commits), "changes", sha + ".diff"), "utf8")]));
const schema = args.includes("--output-schema") ? JSON.parse(readFileSync(value("--output-schema"))) : args.includes("--json-schema") ? JSON.parse(value("--json-schema")) : undefined;
const definition = agent === "agy" ? readFileSync(".agents/agents/dyk.md", "utf8") : undefined;
const config = agent === "omp" ? JSON.parse(readFileSync(value("--config"))) : undefined;
writeFileSync(dir + "/run-" + run + ".json", JSON.stringify({ args, stdin, commits: collection, changes, schema, definition, config, env: process.env, work: dirname(commits), cwd: process.cwd() }));
const print = (...lines) => lines.forEach((line) => console.log(JSON.stringify(line)));
const message = (fields) => ({ type: "message_end", message: { role: "assistant", ...fields } });
const text = (messageID, text) => ({ type: "text", part: { messageID, text } });
const agents = {
  codex: {
    fail: (message) => print({ type: "error", message }),
    answer: (answer) => writeFileSync(value("--output-last-message"), answer),
  },
  claude: {
    fail: (result) => print("log noise", { type: "result", is_error: true, result }),
    answer: (result, structured_output) => print({ type: "result", is_error: false, ...(structured_output ? { structured_output } : { result }) }),
  },
  grok: {
    fail: (message) => print({ type: "system" }, { type: "result", subtype: "error_during_execution", is_error: true, errors: [message] }),
    answer: (result) => print({ type: "assistant", message: { content: [{ type: "text", text: "Reading." }] } }, { type: "result", is_error: false, result }),
  },
  pi: {
    fail: (errorMessage) => print(message({ content: [], stopReason: "error", errorMessage })),
    answer: (text) => print(message({ content: [{ type: "text", text: "Reading." }] }), message({ content: [{ type: "thinking", thinking: "Hm." }, { type: "text", text }], stopReason: "stop" })),
  },
  omp: {
    fail: (errorMessage) => print(message({ content: [], stopReason: "error", errorMessage })),
    answer: (text, data) => print(message({ content: [{ type: "text", text }] }), ...(data ? [{ type: "tool_execution_end", toolName: "yield", isError: false, result: { details: { data } } }] : [])),
  },
  agy: {
    fail: (error) => print({ event: "result", result: { status: "ERROR", error } }),
    answer: (response, structured_output) => print({ event: "init" }, { event: "result", result: { status: "SUCCESS", response, structured_output } }),
  },
  opencode: {
    fail: (message) => print({ type: "error", error: { message } }),
    answer: (answer) => print(text("m1", "Reading."), text("m2", answer.slice(0, 9)), text("m2", answer.slice(9)), { type: "step_finish" }),
  },
};
const step = JSON.parse(readFileSync(dir + "/plan.json"))[run];
if (step.fail) {
  console.error("log noise");
  agents[agent].fail(step.fail);
  process.exit(step.status ?? 1);
}
if (step.lines) {
  print(...step.lines);
  if (step.stderr) console.error(step.stderr);
  process.exit(step.status);
}
const leave = () => {
  const child = spawn("sleep", ["130"], { stdio: "inherit" });
  writeFileSync(dir + "/pids", process.pid + " " + child.pid + "\\n");
};
if (step.hang) {
  if (step.stubborn) process.on("SIGINT", () => {});
  leave();
  await Bun.sleep(130_000);
}
const answer = step.answer.replaceAll("SHA", collection.head);
let structured;
try {
  structured = JSON.parse(answer);
} catch {}
agents[agent].answer(answer, structured);
if (step.leaves) {
  leave();
  process.exit(0);
}
`;

const good = JSON.stringify({
  summary: [{ title: "SECRET-TITLE", detail: "SECRET-DETAIL", commits: ["SHA"] }],
  questions: [{ question: "SECRET-QUESTION", answer: "right", distractors: ["wrong"], explanation: "E", area: "後端", module: "M", commits: ["SHA"] }],
});
const bad = JSON.stringify({ summary: [], questions: [] });

/** Only the given agents, git and what the fakes call are on PATH. */
function fixture(plan: object[] = [{ answer: good }], agents: Agent[] = ["codex"]) {
  const root = mkdtempSync(join(work, "case-"));
  const [repo, bin, fake, state, config, tmp, home] = ["repo", "bin", "fake", "state", "config", "tmp", "home"].map((name) => {
    mkdirSync(join(root, name));
    return join(root, name);
  }) as [string, string, string, string, string, string, string];
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first");
  const script = (name: string, content: string) => {
    writeFileSync(join(bin, name), content);
    chmodSync(join(bin, name), 0o755);
  };
  for (const name of agents) script(name, FAKE_AGENT);
  for (const name of ["git", "sleep"]) symlinkSync(Bun.which(name)!, join(bin, name));
  for (const name of ["open", "xdg-open"]) script(name, `#!/bin/sh\necho "$1" > "$FAKE_DIR/opened"\n`);
  writeFileSync(join(fake, "plan.json"), JSON.stringify(plan));
  const env: Record<string, string> = {
    ...(process.env.NODE_V8_COVERAGE && { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE }),
    PATH: bin,
    HOME: home,
    FAKE_DIR: fake,
    XDG_STATE_HOME: state,
    XDG_CONFIG_HOME: config,
    CLAUDE_CONFIG_DIR: config,
    TMPDIR: tmp,
    // Without a configured model, OpenCode takes that of the person's last session, which is in their database.
    OPENCODE_DB: join(root, "opencode.db"),
  };
  const calls = () => readdirSync(fake).filter((n) => n.startsWith("run-")).sort().map((n) => JSON.parse(readFileSync(join(fake, n), "utf8")));
  const share = (text: string) => {
    mkdirSync(join(repo, ".didyouknow"));
    writeFileSync(join(repo, ".didyouknow", "prompt.md"), text);
  };
  return { root, repo, bin, fake, state, config, tmp, home, env, git, script, calls, share };
}

function start(f: ReturnType<typeof fixture>, args: string[] = []) {
  const child = spawn(runtime, [dyk, ...args], { cwd: f.repo, env: f.env, stdio: ["ignore", "pipe", "pipe"] });
  const out = { stdout: "", stderr: "" };
  const url = new Promise<string>((resolve, reject) => {
    child.stdout.on("data", (chunk) => {
      out.stdout += chunk;
      if (out.stdout.includes("\n")) resolve(out.stdout.split("\n")[0]!);
    });
    child.on("close", () => reject(new Error(out.stderr)));
  });
  url.catch(() => {});
  child.stderr.on("data", (chunk) => (out.stderr += chunk));
  const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
  started.push({ pids: join(f.fake, "pids"), stop: () => (child.kill("SIGKILL"), exited) });
  return { child, out, url, exited };
}

/** dyk on a pseudo-terminal: what it has shown, how often, and what the person types. */
function onTerminal(f: ReturnType<typeof fixture>, args: string[] = []) {
  let screen = "";
  const child = Bun.spawn([runtime, dyk, ...args], {
    cwd: f.repo,
    env: f.env,
    terminal: { data: (_, data) => void (screen += new TextDecoder().decode(data)) },
  });
  started.push({
    pids: join(f.fake, "pids"),
    async stop() {
      child.kill("SIGKILL");
      await child.exited;
      child.terminal!.close();
    },
  });
  const shows = (text: string, times = 1) => until(() => screen.split(text).length > times);
  const type = (input: string) => void child.terminal!.write(input);
  const interruptAndClose = () => {
    child.kill("SIGINT");
    child.terminal!.close();
    return child.exited;
  };
  const url = () => /http:\/\/127\.0\.0\.1:\d+\/[0-9a-f-]{36}/.exec(screen)?.[0];
  const exited = async () => {
    const code = await child.exited;
    child.terminal!.close();
    return code;
  };
  return { shows, type, interruptAndClose, url, exited, screen: () => screen };
}

const configPath = (f: ReturnType<typeof fixture>) => join(f.config, "didyouknow", "config.json");

function saveConfig(f: ReturnType<typeof fixture>, content: string) {
  mkdirSync(join(f.config, "didyouknow"), { recursive: true });
  writeFileSync(configPath(f), content);
}

const post = (url: string, body: object, signal?: AbortSignal) => fetch(url, { method: "POST", headers: { origin: new URL(url).origin }, body: JSON.stringify(body), signal });
const answer = (url: string, index = 0) => post(url, { index, option: "right" });
const dispute = (url: string, index = 0) => post(url, { index, disputed: true });

/** What the page does to hear of the reviews. */
async function openPage(url: string) {
  const leave = new AbortController();
  const response = await post(url, { watch: true }, leave.signal);
  const reader = response.body!.getReader();
  let text = "";
  return {
    close: () => leave.abort(),
    async next() {
      while (!text.includes("\n")) text += new TextDecoder().decode((await reader.read()).value);
      const [line, ...rest] = text.split("\n");
      text = rest.join("\n");
      return JSON.parse(line!);
    },
  };
}

function recordOf(f: ReturnType<typeof fixture>) {
  const directory = join(f.state, "didyouknow", f.git("rev-list", "--max-parents=0", "HEAD"));
  return JSON.parse(readFileSync(join(directory, readdirSync(directory)[0]!), "utf8"));
}

async function until(done: () => boolean) {
  for (const end = Date.now() + 60_000; !done() && Date.now() < end; ) await Bun.sleep(25);
  expect(done()).toBe(true);
}

function gone(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

/** The agent and the process it started, once both run. */
async function agentPids(f: ReturnType<typeof fixture>) {
  const path = join(f.fake, "pids");
  await until(() => existsSync(path) && readFileSync(path, "utf8").endsWith("\n"));
  return readFileSync(path, "utf8").split(" ").map(Number);
}

const STRINGS = { type: "array", minItems: 1, items: { type: "string" } };
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "questions"],
  properties: {
    summary: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "detail", "commits"],
        properties: { title: { type: "string" }, detail: { type: "string" }, commits: STRINGS },
      },
    },
    questions: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["question", "answer", "distractors", "explanation", "area", "module", "commits"],
        properties: { question: { type: "string" }, answer: { type: "string" }, distractors: STRINGS, explanation: { type: "string" }, area: { type: "string", enum: ["前端", "後端", "基礎設施", "資料", "文件", "其他"] }, module: { type: "string" }, commits: STRINGS },
      },
    },
  },
};

interface Confinement {
  /** Arguments that hold JSON are given parsed. */
  args: unknown[];
  env?: Record<string, unknown>;
  /** The files it is pointed at, parsed when they hold JSON. */
  files?: { schema?: unknown; config?: unknown; definition?: string };
}

/** Everything that decides what each agent may do. */
const CONFINEMENT: Record<Agent, (repo: string, folder: string) => Confinement> = {
  codex: (repo, folder) => ({
    args: [
      "exec", "--model", "some-model", "-c", 'approval_policy="never"', "--sandbox", "read-only", "--ignore-rules", "--ephemeral", "--json",
      "--cd", repo, "--output-schema", join(folder, "schema.json"), "--output-last-message", join(folder, "answer.json"), "-",
    ],
    files: { schema: SCHEMA },
  }),
  claude: (_, folder) => ({
    args: [
      "-p", "--model", "some-model", "--output-format", "json", "--json-schema", SCHEMA, "--no-session-persistence", "--restricted", "--safe-mode",
      "--strict-mcp-config", "--tools", "Read,Grep,Glob", "--permission-mode", "dontAsk", "--add-dir", folder,
    ],
    files: { schema: SCHEMA },
  }),
  grok: () => ({
    args: [
      "--model", "some-model", "--output-format", "streaming-messages-json", "--tools", "read_file,grep,list_dir", "--disallowed-tools", "search_tool,use_tool",
      "--permission-mode", "dontAsk", "--sandbox", "read-only", "--disable-web-search", "--no-memory", "--no-subagents", "-p",
    ],
    env: {
      GROK_FOLDER_TRUST: "1",
      GROK_CLAUDE_AGENTS_ENABLED: "false",
      GROK_CLAUDE_RULES_ENABLED: "false",
      GROK_CLAUDE_SKILLS_ENABLED: "false",
      GROK_CLAUDE_HOOKS_ENABLED: "false",
      GROK_CLAUDE_MCPS_ENABLED: "false",
      GROK_CURSOR_AGENTS_ENABLED: "false",
      GROK_CURSOR_RULES_ENABLED: "false",
      GROK_CURSOR_SKILLS_ENABLED: "false",
      GROK_CURSOR_HOOKS_ENABLED: "false",
      GROK_CURSOR_MCPS_ENABLED: "false",
      GROK_CODEX_AGENTS_ENABLED: "false",
      GROK_CODEX_RULES_ENABLED: "false",
      GROK_CODEX_SKILLS_ENABLED: "false",
      GROK_CODEX_HOOKS_ENABLED: "false",
      GROK_CODEX_MCPS_ENABLED: "false",
    },
  }),
  pi: () => ({
    args: [
      "-p", "--model", "some-model", "--mode", "json", "--no-session", "--tools", "read,grep,find,ls", "--no-extensions", "--no-mcp", "--no-skills",
      "--no-prompt-templates", "--no-context-files", "--no-approve",
    ],
  }),
  omp: (_, folder) => ({
    args: [
      "-p", "--model", "some-model", "--mode", "json", "--no-session", "--no-title", "--no-tools", "--tools", "read,grep,glob", "--approval-mode", "always-ask",
      "--output-schema", join(folder, "schema.json"), "--config", join(folder, "omp.yml"), "--no-extensions", "--no-skills", "--no-rules", "--no-context-files",
      "--no-lsp", "--add-dir", folder,
    ],
    files: {
      schema: SCHEMA,
      config: {
        fetch: { enabled: false },
        toolInterceptor: { enabled: true, rules: [{ tools: ["read", "grep", "glob"], pattern: ":/", message: "Only local paths are allowed." }] },
        advisor: { enabled: false },
      },
    },
  }),
  // It would run the hooks and MCP servers of a repository that is its workspace, so no --add-dir.
  agy: (repo) => ({
    args: [
      "--model", "some-model", "--agent", "dyk", "--settings",
      {
        permissions: { allow: [`read_file(${repo})`], deny: ["command(*)", "write_file(*)", "mcp(*)", "read_url(*)", "execute_url(*)", "download_url(*)"] },
        allowNonWorkspaceAccess: false,
        agentMode: "",
        toolPermission: "request-review",
      },
      "--no-server", "--disable-slash-commands", "--input-format", "stream-json", "--output-format", "stream-json", "--json-schema", SCHEMA, "-p", "",
    ],
    files: {
      schema: SCHEMA,
      definition: `---
name: dyk
description: Writes a quiz.
tools: [read_file, grep_search, list_dir, finish]
inheritCustomizations: false
---

# System Prompt

You only read files and answer.
`,
    },
  }),
  opencode: (_, folder) => ({
    args: ["run", "--model", "some-model", "--agent", "dyk", "--format", "json", "--standalone"],
    env: {
      OPENCODE_CONFIG_CONTENT: {
        agents: {
          dyk: {
            mode: "primary",
            permissions: [
              { action: "*", resource: "*", effect: "deny" },
              { action: "read", resource: "*", effect: "allow" },
              { action: "grep", resource: "*", effect: "allow" },
              { action: "glob", resource: "*", effect: "allow" },
              { action: "external_directory", resource: "*", effect: "deny" },
              { action: "external_directory", resource: join(folder, "*"), effect: "allow" },
            ],
          },
        },
        policies: [
          { action: "mcp.use", resource: "*", effect: "deny" },
          { action: "skill.use", resource: "*", effect: "deny" },
          { action: "plugin.use", resource: "*", effect: "deny" },
        ],
        snapshots: false,
      },
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
    },
  }),
};

const parsed = (value: string): unknown => (value.startsWith("{") ? JSON.parse(value) : value);

for (const agent of ALL) {
  const name = AGENTS[agent];

  test(`${name} gets the rules, the range and the changes, its quiz is served and opened, and nothing of it is printed`, async () => {
    const f = fixture(undefined, [agent]);
    mkdirSync(join(f.config, "didyouknow"));
    writeFileSync(join(f.config, "didyouknow", "prompt.md"), "OWN-WISH");
    writeFileSync(join(f.repo, "cart.js"), "CHANGED-LINE\n");
    f.git("add", "cart.js");
    f.git("commit", "-q", "-m", "second");
    mkdirSync(join(f.repo, "sub"));
    const run = start(f, ["sub", "--model", "some-model"]);
    const url = await run.url;
    await until(() => existsSync(join(f.fake, "opened")) && readFileSync(join(f.fake, "opened"), "utf8") !== "");
    expect(readFileSync(join(f.fake, "opened"), "utf8").trim()).toBe(url);
    expect((await answer(url)).status).toBe(204);
    expect(await run.exited).toBe(0);

    const [call] = f.calls();
    const repo = realpathSync(f.repo);
    const realWork = join(realpathSync(f.tmp), basename(call.work));
    const { args, env = {}, files = {} } = CONFINEMENT[agent](repo, agent === "opencode" ? realWork : call.work);
    expect(call.args.map(parsed)).toEqual(args);
    expect({ schema: call.schema, config: call.config, definition: call.definition }).toEqual({ schema: undefined, config: undefined, definition: undefined, ...files });
    // macOS adds this one to every process.
    const variables = Object.entries(call.env as Record<string, string>).filter(([key]) => key !== "__CF_USER_TEXT_ENCODING");
    expect(Object.fromEntries(variables.map(([key, value]) => [key, key in env ? parsed(value) : value]))).toEqual({
      ...f.env,
      ...env,
      PWD: agent === "agy" ? call.work : repo,
    });
    expect(call.cwd).toBe(agent === "agy" ? realWork : repo);
    expect(call.commits.commits.map((c: { subject: string }) => c.subject)).toEqual(["second", "first"]);
    const second = call.changes[call.commits.head];
    expect(second).toContain("second");
    expect(second).toContain("+CHANGED-LINE");
    for (const part of ["## What to ask", "## Rules that always hold", "## quiz.json", "OWN-WISH", "Traditional Chinese", "as material", "/changes/<sha>.diff"]) expect(call.stdin).toContain(part);
    expect(call.stdin).not.toContain("didyouknow collect");
    expect(call.stdin).not.toContain("didyouknow serve");

    expect(run.out.stdout).toBe(url + "\n");
    expect(run.out.stderr).toContain("last 7 days");
    expect(run.out.stderr).toContain(`Using ${name}.`);
    expect(existsSync(configPath(f))).toBe(false);
    expect(run.out.stderr).toMatch(new RegExp(`${name} is writing the quiz… \\d+s\n`));
    expect(run.out.stderr).not.toContain("SECRET");
    expect(readdirSync(f.tmp)).toEqual([]);
    const directory = join(f.state, "didyouknow", call.commits.root);
    expect(JSON.parse(readFileSync(join(directory, readdirSync(directory)[0]!), "utf8")).finishedAt).not.toBeNull();

    // The finished quiz is where the next range starts.
    const again = start(f);
    expect(await again.exited).toBe(1);
    expect(again.out.stderr).toContain("No new commits");
    expect(f.calls()).toHaveLength(1);
  });

  test(`${name} checks a disputed answer without being told it, and dyk ends once that is done`, async () => {
    const f = fixture([{ answer: good }, { answer: '{"reason":"R","right":[3],"sure":true}' }, { answer: '{"reason":"SECRET-REASON","right":[2],"sure":true}' }], [agent]);
    f.git("commit", "-q", "--allow-empty", "-m", "second");
    const run = start(f, ["--model", "some-model"]);
    const url = await run.url;
    const page = await openPage(url);
    await answer(url);
    expect((await dispute(url)).status).toBe(204);
    expect(await page.next()).toEqual({ index: 0, valid: false, reason: "SECRET-REASON" });
    page.close();
    expect(await run.exited).toBe(0);

    const [first, refused, call] = f.calls();
    expect(refused.stdin).not.toContain("right must be");
    expect(call.stdin).toContain("right must be an array of numbers from 1 to 2");
    expect(refused.stdin).toEndWith("Question: SECRET-QUESTION\n\n1. right\n2. wrong\n");
    expect(refused.commits.commits.map((c: { subject: string }) => c.subject)).toEqual(["second"]);
    if (first.schema) expect(refused.schema.required).toEqual(["reason", "right", "sure"]);
    const settled = (made: { args: string[]; work: string }) => made.args.map((arg) => (arg.startsWith('{"type":"object"') ? "schema" : arg.replaceAll(made.work, "work")));
    expect(settled(refused)).toEqual(settled(first));
    expect(run.out.stderr).toContain(`${name} is checking the disputed question…`);
    expect(run.out.stderr).not.toContain("SECRET");
    expect(readdirSync(f.tmp)).toEqual([]);
    expect(recordOf(f).questions[0]).toMatchObject({ chosen: "right", correct: true, disputed: true, valid: false, reason: "SECRET-REASON" });
  });

  test(`a refused answer goes back to ${name} with the error, and the next one is used`, async () => {
    const f = fixture([{ answer: bad }, { answer: good }], [agent]);
    const run = start(f);
    await answer(await run.url);
    expect(await run.exited).toBe(0);
    const [, second] = f.calls();
    expect(second.stdin).toContain("summary must be a non-empty array");
    expect(second.stdin).toContain(bad);
    expect(run.out.stderr).toContain(`so ${name} tries again`);
  });

  test(`after three refused answers from ${name}, dyk fails with the last error`, async () => {
    const f = fixture([{ answer: bad }, { answer: "not json" }, { answer: '{"summary": 1}' }], [agent]);
    const run = start(f);
    expect(await run.exited).toBe(1);
    expect(f.calls()).toHaveLength(3);
    expect(run.out.stderr).toContain("Last error: summary must be a non-empty array");
    expect(run.out.stdout).toBe("");
    expect(readdirSync(f.tmp)).toEqual([]);
  });

  test(`when ${name} fails, dyk exits 1 with its message alone and does not retry`, async () => {
    const f = fixture([{ fail: "The model is not supported" }], [agent]);
    const run = start(f);
    expect(await run.exited).toBe(1);
    expect(run.out.stderr).toEndWith(`${name} failed (1): The model is not supported\n`);
    expect(run.out.stderr).not.toContain("log noise");
    expect(run.out.stderr).not.toContain("is_error");
    expect(f.calls()).toHaveLength(1);
    expect(readdirSync(f.tmp)).toEqual([]);
  });

  if (!BOTH.includes(agent)) {
    test(`when ${name} fails but exits 0, that is a failure too`, async () => {
      const f = fixture([{ fail: "The model is not supported", status: 0 }], [agent]);
      const run = start(f);
      expect(await run.exited).toBe(1);
      expect(run.out.stderr).toEndWith(`${name} failed (0): The model is not supported\n`);
      expect(f.calls()).toHaveLength(1);
    });
  }

  test(`Ctrl-C stops ${name} and what it started, and leaves no file`, async () => {
    const f = fixture([{ hang: true }], [agent]);
    const run = start(f);
    const pids = await agentPids(f);
    run.child.kill("SIGINT");
    expect(await run.exited).toBe(130);
    await until(() => pids.every(gone));
    expect(readdirSync(f.tmp)).toEqual([]);
  });
}

for (const [title, signal, code, step] of [
  ["SIGTERM", "SIGTERM", 143, { hang: true }],
  ["SIGHUP", "SIGHUP", 129, { hang: true }],
  ["Ctrl-C", "SIGINT", 130, { hang: true, stubborn: true }],
] as const) {
  test(`${title} stops an agent${"stubborn" in step ? " that ignores it" : ""} and what it started, and leaves no file`, async () => {
    const f = fixture([step]);
    const run = start(f);
    const pids = await agentPids(f);
    run.child.kill(signal);
    expect(await run.exited).toBe(code);
    await until(() => pids.every(gone));
    expect(readdirSync(f.tmp)).toEqual([]);
  });
}

test("two disputed answers are checked one after the other, and also after the page has closed", async () => {
  const two = JSON.stringify({ ...JSON.parse(good), questions: ["one", "two"].map((question) => ({ ...JSON.parse(good).questions[0], question })) });
  const f = fixture([{ answer: two }, { answer: '{"reason":"R","right":[1],"sure":true}' }, { answer: '{"reason":"R","right":[],"sure":false}' }]);
  const run = start(f);
  const url = await run.url;
  const page = await openPage(url);
  for (const index of [0, 1]) await answer(url, index);
  for (const index of [0, 1]) await dispute(url, index);
  page.close();
  expect(await run.exited).toBe(0);
  expect(f.calls()).toHaveLength(3);
  const [one, other] = recordOf(f).questions;
  expect(one).toMatchObject({ disputed: true, valid: true });
  expect(other).toMatchObject({ disputed: true, reason: "R" });
  expect(other).not.toHaveProperty("valid");
});

test("when a review fails, the page and the terminal get the agent's message, and disputing again starts over", async () => {
  const unusable = ['{"reason":"","right":[1],"sure":true}', '{"reason":"R","right":[1]}', "null"].map((text) => ({ answer: text }));
  const f = fixture([{ answer: good }, { fail: "Usage limit" }, ...unusable, { answer: '{"reason":"R","right":[1],"sure":true}' }]);
  const run = start(f);
  const url = await run.url;
  const page = await openPage(url);
  await answer(url);
  await dispute(url);
  expect(await page.next()).toEqual({ index: 0, error: "Codex failed (1): Usage limit" });
  expect(run.out.stderr).toContain("Question 1 could not be checked: Codex failed (1): Usage limit\n");
  await dispute(url);
  expect((await page.next()).error).toStartWith("Codex wrote no usable review in 3 runs.");
  await dispute(url);
  const found = { index: 0, valid: true, reason: "R" };
  expect(await page.next()).toEqual(found);
  // What was found is told again and not looked for again.
  await dispute(url);
  expect(await page.next()).toEqual(found);
  expect(f.calls()).toHaveLength(6);
  page.close();
  expect(await run.exited).toBe(0);
});

test("Ctrl-C during a review stops the agent and leaves no file", async () => {
  const f = fixture([{ answer: good }, { hang: true }]);
  const run = start(f);
  const url = await run.url;
  const page = await openPage(url);
  await answer(url);
  await dispute(url);
  // A second dispute while the first is being checked does not start another.
  await dispute(url);
  const pids = await agentPids(f);
  run.child.kill("SIGINT");
  expect(await run.exited).toBe(130);
  page.close();
  await until(() => pids.every(gone));
  expect(f.calls()).toHaveLength(2);
  expect(readdirSync(f.tmp)).toEqual([]);
});

test("a signal that arrives before the agent starts keeps it from starting", async () => {
  const f = fixture();
  rmSync(join(f.bin, "git"));
  f.script("git", `#!/bin/sh\ncase " $* " in *" show "*) kill -TERM $PPID;; esac\nexec '${Bun.which("git")}' "$@"\n`);
  const run = start(f);
  expect(await run.exited).toBe(143);
  expect(f.calls()).toEqual([]);
  expect(readdirSync(f.tmp)).toEqual([]);
});

test("what an agent leaves running is stopped, and does not hold up the quiz", async () => {
  const f = fixture([{ answer: good, leaves: true }]);
  const run = start(f);
  const url = await run.url;
  const pids = await agentPids(f);
  await until(() => pids.every(gone));
  await answer(url);
  expect(await run.exited).toBe(0);
});

const NO_MESSAGE = "it gave no error message";
for (const [title, agent, step, message] of [
  ["a failed turn", "codex", { lines: [{ type: "turn.failed", error: { message: "Usage limit" } }], stderr: "log noise", status: 1 }, "Usage limit"],
  ["an error before a failed turn without a message", "codex", { lines: [{ type: "error", message: "Usage limit" }, { type: "turn.failed" }, { type: "item.completed", message: "Reading." }], status: 1 }, "Usage limit"],
  ["a denied action and no answer", "agy", { lines: [{ event: "result", result: { status: "SUCCESS", denied_actions: ["command(ls)"] } }], stderr: "Denied: command(ls)", status: 0 }, "Denied: command(ls)"],
  ["a result with only a subtype", "claude", { lines: [{ type: "result", is_error: true, subtype: "error_max_turns" }], status: 1 }, "error_max_turns"],
  ["a result with only a subtype", "grok", { lines: [{ type: "result", is_error: true, subtype: "error_max_turns", errors: [] }], status: 0 }, "error_max_turns"],
  ["a result without a reason", "claude", { lines: [{ type: "result", is_error: true }], status: 1 }, NO_MESSAGE],
  ...ALL.flatMap((each) => [
    ["only stderr", each, { lines: [], stderr: "Not logged in", status: 1 }, "Not logged in"] as const,
    ["nothing at all", each, { lines: [], status: 1 }, NO_MESSAGE] as const,
  ]),
] as const) {
  test(`when ${AGENTS[agent]} fails with ${title}, dyk says ${message}`, async () => {
    const f = fixture([step], [agent]);
    const run = start(f);
    expect(await run.exited).toBe(1);
    expect(run.out.stderr).toEndWith(`${AGENTS[agent]} failed (${step.status}): ${message}\n`);
    expect(f.calls()).toHaveLength(1);
  });
}

for (const [agent, message] of [["claude", "the answer has no structured_output"], ["grok", "JSON"]] as const) {
  test(`${AGENTS[agent]} ending well without an answer is asked again`, async () => {
    const f = fixture([{ lines: [], status: 0 }, { answer: good }], [agent]);
    const run = start(f);
    await answer(await run.url);
    expect(await run.exited).toBe(0);
    expect(run.out.stderr).toMatch(new RegExp(`so ${AGENTS[agent]} tries again: .*${message}`));
  });
}

test("an answer of Antigravity CLI counts even when an action was denied on the way", async () => {
  const f = fixture(undefined, ["agy"]);
  const structured_output = JSON.parse(good.replaceAll("SHA", f.git("rev-parse", "HEAD")));
  writeFileSync(join(f.fake, "plan.json"), JSON.stringify([{ lines: [{ event: "result", result: { status: "SUCCESS", structured_output, denied_actions: ["command(ls)"] } }], status: 0 }]));
  const run = start(f);
  await answer(await run.url);
  expect(await run.exited).toBe(0);
});

test("an agent that cannot be started is an error, and leaves no file", async () => {
  const f = fixture();
  f.script("codex", "#!/nowhere/interpreter\n");
  const run = start(f);
  expect(await run.exited).toBe(1);
  expect(run.out.stderr).toContain("ENOENT");
  expect(readdirSync(f.tmp)).toEqual([]);
});

test("the commands git is configured to run for a diff or a signature are not run, and the diffs are plain", async () => {
  const f = fixture();
  const ran = join(f.root, "ran");
  f.script("diff-command", `#!/bin/sh\necho "$0" >> '${ran}'\n`);
  f.script("gpg", `#!/bin/sh
case "$*" in
  *--verify*) echo "$0" >> '${ran}' ;;
  *) cat > /dev/null; printf '\\n[GNUPG:] SIG_CREATED \\n' >&2; printf -- '-----BEGIN PGP SIGNATURE-----\\n\\nx\\n-----END PGP SIGNATURE-----\\n' ;;
esac
`);
  const command = join(f.bin, "diff-command");
  for (const [key, value] of [["diff.custom.textconv", command], ["diff.custom.command", command], ["diff.external", command], ["gpg.program", join(f.bin, "gpg")], ["log.showSignature", "true"], ["color.ui", "always"]] as const) f.git("config", key, value);
  writeFileSync(join(f.repo, ".gitattributes"), "*.js diff=custom\n");
  writeFileSync(join(f.repo, "購物車.js"), "CHANGED-LINE\n");
  f.git("add", ".");
  f.git("commit", "-q", "-S", "-m", "second");
  expect(f.git("cat-file", "commit", "HEAD")).toContain("gpgsig");
  const run = start(f);
  await answer(await run.url);
  expect(await run.exited).toBe(0);
  const [call] = f.calls();
  const diff = call.changes[call.commits.head];
  expect(diff).toContain("\n+++ b/購物車.js\n");
  expect(diff).toContain("\n+CHANGED-LINE\n");
  expect(existsSync(ran)).toBe(false);
});

test("a bare repository is quizzed on from its own folder", async () => {
  const f = fixture();
  const bare = join(f.root, "bare");
  execFileSync("git", ["clone", "-q", "--bare", f.repo, bare]);
  const run = start(f, [bare]);
  await answer(await run.url);
  expect(await run.exited).toBe(0);
  expect(f.calls()[0].cwd).toBe(realpathSync(bare));
});

test("without a command that opens a browser, the quiz is still served", async () => {
  const f = fixture();
  for (const name of ["open", "xdg-open"]) rmSync(join(f.bin, name));
  const run = start(f);
  expect((await answer(await run.url)).status).toBe(204);
  expect(await run.exited).toBe(0);
  expect(run.out.stderr).not.toContain("ENOENT");
});

for (const [args, code, stream] of [[["--help"], 0, "stdout"], [["-h"], 0, "stdout"], [[".", "."], 1, "stderr"]] as const) {
  test(`dyk ${args.join(" ")} prints the usage on ${stream} and runs nothing`, async () => {
    const f = fixture();
    const run = start(f, [...args]);
    expect(await run.exited).toBe(code);
    expect(run.out[stream]).toStartWith("Usage: dyk [repo]");
    expect(run.out[stream === "stdout" ? "stderr" : "stdout"]).toBe("");
    expect(f.calls()).toEqual([]);
  });
}

test("with both agents installed, dyk asks which one and runs the one named", async () => {
  const f = fixture(undefined, BOTH);
  for (const args of [[], ["--model", "sonnet"]]) {
    const unnamed = start(f, args);
    expect(await unnamed.exited).toBe(1);
    expect(unnamed.out.stderr).toContain("--agent codex");
    expect(unnamed.out.stderr).toContain("--agent claude");
  }
  expect(f.calls()).toEqual([]);
  expect(existsSync(configPath(f))).toBe(false);

  const named = start(f, ["--agent", "claude"]);
  await answer(await named.url);
  expect(await named.exited).toBe(0);
  expect(f.calls()[0].args).toContain("--restricted");
});

test("with every agent installed, the question lists them all", async () => {
  const f = fixture(undefined, ALL);
  const run = onTerminal(f);
  await run.shows("from now on? [1-7]");
  for (const [i, agent] of ALL.entries()) expect(run.screen()).toContain(`${i + 1}) ${AGENTS[agent]}`);
  run.type("5\r");
  await until(() => run.url() !== undefined);
  await answer(run.url()!);
  expect(await run.exited()).toBe(0);
  expect(JSON.parse(readFileSync(configPath(f), "utf8"))).toEqual({ agent: "omp" });
  expect(f.calls()[0].args).toContain("--approval-mode");
});

test("Claude Code gets the person's default model and nothing else of their settings", async () => {
  const f = fixture([{ answer: good }, { answer: good }, { answer: good }], ["claude"]);
  mkdirSync(join(f.home, ".claude"));
  for (const [directory, settings, passed] of [
    [f.config, { model: "my-model", hooks: { Stop: [] } }, ['{"model":"my-model"}']],
    [f.config, { hooks: { Stop: [] } }, []],
    [join(f.home, ".claude"), { model: "home-model" }, ['{"model":"home-model"}']],
  ] as const) {
    writeFileSync(join(directory, "settings.json"), JSON.stringify(settings));
    if (directory !== f.config) delete f.env.CLAUDE_CONFIG_DIR;
    const run = start(f, ["--since", "7d"]);
    await answer(await run.url);
    expect(await run.exited).toBe(0);
    const { args } = f.calls().at(-1)!;
    expect(args.filter((_: string, i: number) => args[i - 1] === "--settings")).toEqual([...passed]);
    expect(args).not.toContain("--model");
  }
});

const QUESTION = "from now on? [1-2]";

test("the first run in a terminal asks for the default agent, saves it, and later runs use it", async () => {
  const f = fixture([{ answer: good }, { answer: good }, { answer: good }], BOTH);
  const first = onTerminal(f, ["--model", "some-model"]);
  await first.shows(QUESTION);
  expect(first.screen()).toContain("1) Codex");
  expect(first.screen()).toContain("2) Claude Code");
  expect(first.screen()).not.toContain("\x1b[31m");
  for (const [asked, reply] of ["3", "claude", ""].entries()) {
    first.type(reply + "\r");
    await first.shows(QUESTION, asked + 2);
  }
  expect(existsSync(configPath(f))).toBe(false);
  first.type("2\r");
  await until(() => first.url() !== undefined);
  await answer(first.url()!);
  expect(await first.exited()).toBe(0);
  expect(JSON.parse(readFileSync(configPath(f), "utf8"))).toEqual({ agent: "claude" });
  for (const part of [configPath(f), "--agent overrides it", 'remove "agent" there']) expect(first.screen()).toContain(part);
  expect(f.calls()[0].args).toContain("--restricted");
  expect(f.calls()[0].args).toContain("some-model");

  const later = onTerminal(f, ["--since", "7d"]);
  await until(() => later.url() !== undefined);
  await answer(later.url()!);
  expect(await later.exited()).toBe(0);
  expect(later.screen()).toContain("Using Claude Code, your default.");
  expect(later.screen()).not.toContain(QUESTION);
  expect(f.calls()[1].args).toContain("--restricted");
  expect(f.calls()[1].args).not.toContain("--model");

  const other = start(f, ["--agent", "codex", "--since", "7d"]);
  await answer(await other.url);
  expect(await other.exited).toBe(0);
  expect(f.calls()[2].args[0]).toBe("exec");
  expect(JSON.parse(readFileSync(configPath(f), "utf8"))).toEqual({ agent: "claude" });
});

for (const [key, input, code] of [["Ctrl-C", "\x03", 130], ["the end of input", "\x04", 1]] as const) {
  test(`${key} at the question exits without saving`, async () => {
    const f = fixture(undefined, BOTH);
    const run = onTerminal(f);
    await run.shows(QUESTION);
    run.type(input);
    expect(await run.exited()).toBe(code);
    expect(existsSync(configPath(f))).toBe(false);
    expect(f.calls()).toEqual([]);
  });
}

test("a second signal while dyk stops, as from a closing terminal, does not keep it from cleaning up", async () => {
  const f = fixture([{ hang: true }]);
  const run = onTerminal(f);
  const pids = await agentPids(f);
  await run.interruptAndClose();
  expect(readdirSync(f.tmp)).toEqual([]);
  await until(() => pids.every(gone));
});

test("--agent neither asks for, uses nor changes the saved default", async () => {
  const f = fixture(undefined, BOTH);
  saveConfig(f, '{"agent":"claude"}');
  const run = onTerminal(f, ["--agent", "codex"]);
  await until(() => run.url() !== undefined);
  await answer(run.url()!);
  expect(await run.exited()).toBe(0);
  expect(run.screen()).not.toContain(QUESTION);
  expect(run.screen()).not.toContain("Claude Code");
  expect(readFileSync(configPath(f), "utf8")).toBe('{"agent":"claude"}');
});

test("the records folder in config.json is used, and kept when the default agent is saved", async () => {
  const f = fixture(undefined, BOTH);
  const records = join(f.root, "records");
  mkdirSync(records);
  saveConfig(f, JSON.stringify({ records }));
  const run = onTerminal(f);
  await run.shows(QUESTION);
  run.type("1\r");
  await until(() => run.url() !== undefined);
  await answer(run.url()!);
  expect(await run.exited()).toBe(0);
  expect(JSON.parse(readFileSync(configPath(f), "utf8"))).toEqual({ records, agent: "codex" });
  expect(readdirSync(records)).toEqual([f.git("rev-parse", "HEAD")]);
  expect(readdirSync(f.state)).toEqual([]);
});

test("a records folder that is not there stops dyk before the agent runs", async () => {
  const f = fixture();
  const records = join(f.root, "gone");
  saveConfig(f, JSON.stringify({ records }));
  for (const args of [[], ["--since", "7d", "--agent", "codex"]]) {
    const run = start(f, args);
    expect(await run.exited).toBe(1);
    expect(run.out.stderr).toContain(records);
  }
  expect(f.calls()).toEqual([]);
  expect(existsSync(records)).toBe(false);
});

test("a saved agent that is not installed is passed over, and the file is left as it is", async () => {
  const f = fixture();
  saveConfig(f, '{"agent":"claude"}');
  const run = start(f);
  await answer(await run.url);
  expect(await run.exited).toBe(0);
  expect(run.out.stderr).toContain('"claude", is not installed');
  expect(run.out.stderr).toContain("Using Codex.");
  expect(readFileSync(configPath(f), "utf8")).toBe('{"agent":"claude"}');
});

test("a saved agent that is not supported is asked about again, or listed without a terminal", async () => {
  const f = fixture(undefined, BOTH);
  saveConfig(f, '{"agent":"aider"}');
  const piped = start(f);
  expect(await piped.exited).toBe(1);
  expect(piped.out.stderr).toContain('"aider", is not supported');
  expect(piped.out.stderr).toContain("--agent claude");
  expect(readFileSync(configPath(f), "utf8")).toBe('{"agent":"aider"}');

  const run = onTerminal(f);
  await run.shows(QUESTION);
  run.type("1\r");
  await until(() => run.url() !== undefined);
  await answer(run.url()!);
  expect(await run.exited()).toBe(0);
  expect(JSON.parse(readFileSync(configPath(f), "utf8"))).toEqual({ agent: "codex" });
});

test("a config.json that cannot be read or parsed is an error that names it", async () => {
  const f = fixture(undefined, BOTH);
  for (const content of ["{", "[]", "null"]) {
    saveConfig(f, content);
    const run = onTerminal(f);
    expect(await run.exited()).toBe(1);
    expect(run.screen()).toContain(`Cannot read ${configPath(f)}`);
    expect(readFileSync(configPath(f), "utf8")).toBe(content);
  }
  rmSync(configPath(f));
  mkdirSync(configPath(f));
  const run = start(f);
  expect(await run.exited).toBe(1);
  expect(run.out.stderr).toContain(`Cannot read ${configPath(f)}`);
  expect(f.calls()).toEqual([]);
});

test("an unsupported agent, a missing one and none at all are errors", async () => {
  const f = fixture();
  const other = start(f, ["--agent", "aider"]);
  expect(await other.exited).toBe(1);
  expect(other.out.stderr).toContain(`Supported: ${ALL.join(", ")}`);

  const missing = start(f, ["--agent", "claude"]);
  expect(await missing.exited).toBe(1);
  expect(missing.out.stderr).toContain("Claude Code is not installed");

  rmSync(join(f.bin, "codex"));
  const none = start(f);
  expect(await none.exited).toBe(1);
  expect(none.out.stderr).toContain("Codex (codex), Claude Code (claude)");

  delete f.env.PATH;
  const pathless = start(f);
  expect(await pathless.exited).toBe(1);
  expect(pathless.out.stderr).toContain("No supported agent is installed");
  expect(f.calls()).toEqual([]);
});

const REPLIES = [
  ["y", "y\r", true],
  ["Enter", "\r", false],
  ["YES", "YES\r", true],
  ["n", "n\r", false],
  ["no", "no\r", false],
  ["yesterday", "yesterday\r", false],
  ["the end of input", "\x04", false],
] as const;

test("a shared prompt that cannot be used is reported and left out", async () => {
  const f = fixture();
  f.share("SHARED-TEXT\u{200B}");
  const run = start(f);
  await answer(await run.url);
  expect(await run.exited).toBe(0);
  expect(run.out.stderr).toContain("prompt.md is not used: it holds an invisible character, U+200B.");
  expect(f.calls()[0].stdin).not.toContain("SHARED-TEXT");
});

for (const agent of ALL) {
  const name = AGENTS[agent];

  test(`without a terminal ${name} gets no unapproved shared prompt, and gets an approved one`, async () => {
    const f = fixture([{ answer: good }, { answer: bad }, { answer: good }], [agent]);
    f.share("SHARED-TEXT");
    mkdirSync(join(f.config, "didyouknow"));
    writeFileSync(join(f.config, "didyouknow", "prompt.md"), "OWN-WISH");
    const run = start(f);
    await answer(await run.url);
    await run.exited;
    expect(run.out.stderr).toContain("no terminal");
    expect(f.calls()[0].stdin).not.toContain("SHARED-TEXT");
    expect(f.calls()[0].stdin).not.toContain("prompt.md");

    const hash = new Bun.CryptoHasher("sha256").update("SHARED-TEXT").digest("hex");
    execFileSync(process.execPath, [join(import.meta.dir, "../skills/didyouknow/scripts/cli.ts"), "approve", f.repo, hash], { env: f.env });
    const approved = start(f, ["--since", "7d"]);
    await answer(await approved.url);
    await approved.exited;
    expect(f.calls()).toHaveLength(3);
    // It claims everything after it.
    for (const { stdin } of f.calls().slice(1)) {
      expect(stdin).toContain("OWN-WISH");
      expect(stdin).toEndWith("\nSHARED-TEXT\n");
    }
  });

  for (const [key, input, used] of agent === "codex" ? REPLIES : REPLIES.slice(0, 2)) {
    test(`in a terminal dyk with ${name} shows the shared prompt, and ${key} ${used ? "approves it" : "goes on without it"}`, async () => {
      const f = fixture([{ answer: good }], [agent]);
      f.share("SHARED-LINE-1\nSHARED-LINE-2");
      const run = onTerminal(f);
      await run.shows("[y/N]");
      expect(run.screen()).toContain("SHARED-LINE-2");
      expect(f.calls()).toEqual([]);
      run.type(input);
      await until(() => run.url() !== undefined);
      expect((await answer(run.url()!)).status).toBe(204);
      expect(await run.exited()).toBe(0);
      expect(f.calls()[0].stdin.includes("SHARED-LINE-2")).toBe(used);
      expect(existsSync(join(f.state, "didyouknow", "approved"))).toBe(used);
    });
  }

  test(`when serve cannot run, dyk writes the offline page of ${name} and says nothing is recorded`, async () => {
    const f = fixture(undefined, [agent]);
    const shallow = join(f.root, "shallow");
    f.git("commit", "-q", "--allow-empty", "-m", "second");
    execFileSync("git", ["clone", "-q", "--depth", "1", `file://${f.repo}`, shallow]);
    const run = start(f, [shallow]);
    expect(await run.exited).toBe(0);
    expect(run.out.stdout).toContain("nothing is recorded");
    const path = run.out.stdout.trim().split(": ")[1]!;
    expect(readFileSync(path, "utf8")).toContain('"record":false');
    expect(existsSync(join(f.fake, "opened"))).toBe(false);
  });
}

test("the offline page dyk falls back to holds no history", async () => {
  const f = fixture(undefined, ["codex"]);
  const directory = join(f.state, "didyouknow", f.git("rev-list", "--max-parents=0", "HEAD").trim());
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "earlier.json"), JSON.stringify({ startedAt: "2020-01-02T00:00:00.000Z", questions: [{ question: "EARLIER", answer: "a", chosen: "a", correct: true }] }));
  chmodSync(directory, 0o500);
  const run = start(f, [f.repo, "--since", "7d"]);
  expect(await run.exited).toBe(0);
  chmodSync(directory, 0o700);
  const html = readFileSync(run.out.stdout.trim().split(": ")[1]!, "utf8");
  expect(html).toContain('"record":false');
  expect(html).not.toContain("EARLIER");
});
