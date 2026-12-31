#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { collect, parseSince } from "./collect.ts";
import { baseGuide, CONFIG_PATH, ownSection, PROMPT_PATH, recordsDir, STATE_DIR } from "./prompt.ts";
import { render } from "./render.ts";
import { serve } from "./serve.ts";
import { approve, sharedSection } from "./shared.ts";

const USAGE = `Usage:
  didyouknow guide [repo]                         print the instructions an agent follows to write a quiz
  didyouknow approve <repo> <hash>                allow the repository's shared prompt, as it is now
  didyouknow collect [repo] [--since 7d]          print the commits in range as JSON
  didyouknow render <commits.json> <quiz.json>    print the quiz as a single HTML file
  didyouknow serve <commits.json> <quiz.json>     serve the quiz on this machine and record the answers

--since takes 12h, 7d, 2w, a date such as 2026-01-31, or a tag or commit, which is itself left out. Without it,
collect covers what is new since the last finished quiz of the repository, or the last 7 days if there is none.

To change what the quiz asks, write your own instructions in
${PROMPT_PATH}
and guide adds them to what the agent reads.

A team can share such instructions in .didyouknow/prompt.md at the top of its repository. guide includes them
only after you approved that exact text. This guards against changes you have not seen, not against an agent
that ignores its instructions.

serve records each run in
${STATE_DIR}/<root commit>/
To keep the records in another folder, name it as "records" in
${CONFIG_PATH}`;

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
    console.log(JSON.stringify(collect(args[0] ?? ".", values.since === undefined ? { stateDir: recordsDir() } : parseSince(values.since)), null, 2));
  } else if (command === "render" && args.length === 2 && values.since === undefined) {
    const [commits, quiz] = await Promise.all(args.map(readJson));
    process.stdout.write(await render(commits, quiz));
  } else if (command === "serve" && args.length === 2 && values.since === undefined) {
    const [commits, quiz] = await Promise.all(args.map(readJson));
    console.log(await serve(commits, quiz, recordsDir()));
  } else {
    throw new Error(USAGE);
  }
}

async function guide(repo: string) {
  return (await baseGuide()) + (await ownSection()) + sharedSection(repo, STATE_DIR);
}

async function readJson(path: string) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw new Error(`Cannot read ${path}: ${(error as Error).message}`, { cause: error });
  }
}

main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
