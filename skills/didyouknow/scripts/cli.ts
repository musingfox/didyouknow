#!/usr/bin/env bun
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { collect, parseSince } from "./collect.ts";
import { render } from "./render.ts";
import { serve } from "./serve.ts";
import { approve, sharedSection } from "./shared.ts";

const PROMPT_PATH = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "didyouknow", "prompt.md");
const STATE_DIR = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "didyouknow");

const USAGE = `Usage:
  didyouknow guide [repo]                         print the instructions an agent follows to write a quiz
  didyouknow approve <repo> <hash>                allow the repository's shared prompt, as it is now
  didyouknow collect [repo] [--since 7d]          print the commits in range as JSON
  didyouknow render <commits.json> <quiz.json>    print the quiz as a single HTML file
  didyouknow serve <commits.json> <quiz.json>     serve the quiz on this machine and record the answers

--since takes 12h, 7d, 2w or a date such as 2026-01-31. Without it, collect covers what is new since the
last finished quiz of the repository, or the last 7 days if there is none.

To change what the quiz asks, write your own instructions in
${PROMPT_PATH}
and guide adds them to what the agent reads.

A team can share such instructions in .didyouknow/prompt.md at the top of its repository. guide includes them
only after you approved that exact text. This guards against changes you have not seen, not against an agent
that ignores its instructions.

serve records each run in
${STATE_DIR}/<root commit>/`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { since: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  const [command, ...args] = positionals;
  if (values.help) {
    console.log(USAGE);
  } else if (command === "guide" && args.length <= 1 && values.since === undefined) {
    process.stdout.write(await guide(args[0] ?? "."));
  } else if (command === "approve" && args.length === 2 && values.since === undefined) {
    console.log(`Approved ${approve(args[0]!, args[1]!, STATE_DIR)}`);
  } else if (command === "collect" && args.length <= 1) {
    console.log(JSON.stringify(collect(args[0] ?? ".", values.since === undefined ? { stateDir: STATE_DIR } : parseSince(values.since)), null, 2));
  } else if (command === "render" && args.length === 2 && values.since === undefined) {
    const [commits, quiz] = await Promise.all(args.map(readJson));
    process.stdout.write(await render(commits, quiz));
  } else if (command === "serve" && args.length === 2 && values.since === undefined) {
    const [commits, quiz] = await Promise.all(args.map(readJson));
    console.log(await serve(commits, quiz, STATE_DIR));
  } else {
    throw new Error(USAGE);
  }
}

async function guide(repo: string) {
  const base = await readFile(new URL("./guide.md", import.meta.url), "utf8");
  const custom = await readFile(PROMPT_PATH, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  const own = custom.trim() === "" ? "" : `
## The person's own instructions

These come from the person and win over "What to ask" where they differ. The steps, the quiz.json format
and "Rules that always hold" still hold.

${custom.trim()}
`;
  return base + own + sharedSection(repo, STATE_DIR);
}

async function readJson(path: string) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read ${path}: ${(error as Error).message}`);
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
