import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Collection } from "../skills/didyouknow/scripts/collect.ts";
import { serve } from "../skills/didyouknow/scripts/serve.ts";

const cli = join(import.meta.dir, "../skills/didyouknow/scripts/cli.ts");
setDefaultTimeout(60_000);
let work: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "didyouknow-since-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

function fixture() {
  const repo = mkdtempSync(join(work, "repo-"));
  const state = mkdtempSync(join(work, "state-"));
  const git = (args: string[], date?: Date) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: date ? { ...process.env, GIT_AUTHOR_DATE: date.toISOString(), GIT_COMMITTER_DATE: date.toISOString() } : process.env,
    }).trim();
  git(["init", "-q", "-b", "main"]);
  const commit = (name: string, date?: Date) => {
    writeFileSync(join(repo, name), `${name}\n`);
    git(["add", "--", name]);
    git(["commit", "-qm", name], date);
  };
  return { repo, state, git, commit };
}

function run(repo: string, state: string, ...args: string[]) {
  const result = spawnSync(cli, ["collect", repo, ...args], { encoding: "utf8", env: { ...process.env, XDG_STATE_HOME: state, XDG_CONFIG_HOME: work } });
  const collection: Collection | undefined = result.status === 0 ? JSON.parse(result.stdout) : undefined;
  return { ...result, collection, subjects: collection?.commits.map((c) => c.subject).sort() };
}

async function quiz(repo: string, state: string, { finish = true, args = ["--since", "60d"] } = {}) {
  const { collection, stderr } = run(repo, state, ...args);
  if (!collection) throw new Error(stderr);
  const commits = [collection.commits[0]!.sha];
  const questions = ["one", "two"].map((question) => ({ question, answer: "right", distractors: ["wrong"], explanation: "E", area: "後端", module: "M", commits }));
  const url = await serve(collection, { summary: [{ title: "T", detail: "D", commits }], questions }, join(state, "didyouknow"));
  for (const index of finish ? [0, 1] : [0]) {
    const response = await fetch(url, { method: "POST", headers: { origin: new URL(url).origin }, body: JSON.stringify({ index, option: "right" }) });
    expect(response.status).toBe(204);
  }
  await Bun.sleep(5);
  return collection;
}

test("with no record, or only an unfinished one, the range is the last 7 days", async () => {
  const { repo, state, commit } = fixture();
  commit("old", daysAgo(30));
  commit("recent", daysAgo(1));
  const before = run(repo, state);
  expect(before.subjects).toEqual(["recent"]);
  expect(before.stderr).toBe("No finished quiz to start from: covering the last 7 days.\n");

  await quiz(repo, state, { finish: false });
  const after = run(repo, state);
  expect(after.subjects).toEqual(["recent"]);
  expect(after.stderr).toBe(before.stderr);
});

test("a finished quiz moves the range to what is new, and nothing new is an error", async () => {
  const { repo, state, commit } = fixture();
  commit("first", daysAgo(3));
  const taken = await quiz(repo, state);

  const nothing = run(repo, state);
  expect(nothing.status).toBe(1);
  expect(nothing.stdout).toBe("");
  expect(nothing.stderr).toMatch(/^No new commits in .+ since the quiz of \d{4}-\d\d-\d\d\. Use --since to choose a period\.\n$/);

  commit("second");
  const next = run(repo, state);
  expect(next.subjects).toEqual(["second"]);
  expect(next.collection!.since).toBe(taken.until);
  expect(next.stderr).toMatch(/^Covering what is new since the quiz of \d{4}-\d\d-\d\d\.\n$/);

  const explicit = run(repo, state, "--since", "7d");
  expect(explicit.subjects).toEqual(["first", "second"]);
  expect(explicit.stderr).toBe("");
});

test("the latest finished quiz counts, not a later unfinished one, and clones share it", async () => {
  const { repo, state, git, commit } = fixture();
  commit("first");
  await quiz(repo, state);
  commit("second");
  await quiz(repo, state);
  commit("third");
  await quiz(repo, state, { finish: false });
  expect(run(repo, state).subjects).toEqual(["third"]);

  const clone = join(mkdtempSync(join(work, "clone-")), "clone");
  git(["clone", "-q", repo, clone]);
  expect(run(clone, state).subjects).toEqual(["third"]);
});

test("an old-dated commit merged after the quiz is included", async () => {
  const { repo, state, git, commit } = fixture();
  commit("base", daysAgo(50));
  git(["checkout", "-qb", "side"]);
  commit("late-merge", daysAgo(40));
  git(["checkout", "-q", "main"]);
  commit("first", daysAgo(1));
  await quiz(repo, state);
  git(["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
  expect(run(repo, state).subjects).toEqual(["late-merge"]);
});

async function rewritten() {
  const { repo, state, git, commit } = fixture();
  commit("base", daysAgo(5));
  git(["checkout", "-qb", "work"]);
  commit("feature", daysAgo(4));
  await quiz(repo, state);
  git(["checkout", "-q", "main"]);
  commit("upstream", daysAgo(3));
  git(["checkout", "-q", "work"]);
  git(["rebase", "-q", "main"]);
  commit("after");
  return { repo, state, git };
}

test("after a rebase, a change the old history already had is left out", async () => {
  const { repo, state } = await rewritten();
  expect(run(repo, state).subjects).toEqual(["after", "upstream"]);
});

test("when the old head is gone, the range is what is dated after the last quiz", async () => {
  const { repo, state, git } = await rewritten();
  git(["reflog", "expire", "--expire=now", "--all"]);
  git(["update-ref", "-d", "ORIG_HEAD"]);
  git(["gc", "-q", "--prune=now"]);
  // The rebase dated its copy of "feature" after the quiz; "upstream" is older.
  expect(run(repo, state).subjects).toEqual(["after", "feature"]);
});

test("a shallow clone takes the last 7 days", async () => {
  const { repo, state, git, commit } = fixture();
  commit("first", daysAgo(2));
  await quiz(repo, state);
  commit("second", daysAgo(1));
  const shallow = join(mkdtempSync(join(work, "shallow-")), "clone");
  git(["clone", "-q", "--depth", "2", `file://${repo}`, shallow]);
  commit("third");
  git(["-C", shallow, "pull", "-q"]);
  const result = run(shallow, state);
  expect(result.subjects).toContain("second");
  expect(result.stderr).toContain("last 7 days");
});

test("a broken record is an error that names the file, and --since still works", async () => {
  const { repo, state, commit } = fixture();
  commit("first");
  const { root } = await quiz(repo, state);
  const directory = join(state, "didyouknow", root!);
  expect(readdirSync(directory)).toHaveLength(1);
  const broken = join(directory, "broken.json");
  const good = JSON.parse(readFileSync(join(directory, readdirSync(directory)[0]!), "utf8"));
  const tampered = [{ head: "HEAD" }, { head: "--output=written" }, { startedAt: 1 }, { finishedAt: 1 }, { until: "soon" }]
    .map((change) => JSON.stringify({ ...good, ...change }));
  for (const content of ["{", "{}", "null", ...tampered]) {
    writeFileSync(broken, content);
    const result = run(repo, state);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(broken);
    expect(result.stderr).toContain("--since");
  }
  expect(run(repo, state, "--since", "7d").subjects).toEqual(["first"]);
});

test("a records path that is not a folder is an error that names it", () => {
  const { repo, state, commit, git } = fixture();
  commit("first");
  const directory = join(state, "didyouknow", git(["rev-parse", "HEAD"]));
  mkdirSync(join(state, "didyouknow"));
  writeFileSync(directory, "");
  const result = run(repo, state);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`Cannot read ${directory}`);
  expect(result.stderr).toContain("--since");
});

test("what only the quizzed branch holds is not collected again from another branch", async () => {
  const { repo, state, git, commit } = fixture();
  commit("base", daysAgo(5));
  git(["checkout", "-qb", "work"]);
  commit("feature", daysAgo(4));
  await quiz(repo, state);
  git(["checkout", "-q", "main"]);
  commit("upstream", daysAgo(3));
  expect(run(repo, state).subjects).toEqual(["upstream"]);
});
