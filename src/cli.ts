#!/usr/bin/env bun
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { collect, parseSince } from "./collect.ts";
import { render } from "./render.ts";

const USAGE = `Usage:
  didyouknow guide                                print the instructions an agent follows to write a quiz
  didyouknow collect [repo] [--since 7d]          print the commits in range as JSON
  didyouknow render <commits.json> <quiz.json>    print the quiz as a single HTML file

--since takes 12h, 7d, 2w or a date such as 2026-01-31.`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { since: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  const [command, ...args] = positionals;
  if (values.help) {
    console.log(USAGE);
  } else if (command === "guide" && args.length === 0 && values.since === undefined) {
    process.stdout.write(await readFile(new URL("./guide.md", import.meta.url), "utf8"));
  } else if (command === "collect" && args.length <= 1) {
    console.log(JSON.stringify(collect(args[0] ?? ".", parseSince(values.since ?? "7d")), null, 2));
  } else if (command === "render" && args.length === 2 && values.since === undefined) {
    const [commits, quiz] = await Promise.all(args.map(readJson));
    process.stdout.write(await render(commits, quiz));
  } else {
    throw new Error(USAGE);
  }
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
