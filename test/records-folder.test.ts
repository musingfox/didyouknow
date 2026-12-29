import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "../skills/didyouknow/scripts/cli.ts");
let work: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "didyouknow-records-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

function fixture(records: unknown) {
  const home = mkdtempSync(join(work, "home-"));
  const repo = join(home, "repo");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" }).trim();
  execFileSync("git", ["init", "-q", repo]);
  git("commit", "-q", "--allow-empty", "-m", "first");
  mkdirSync(join(home, "config", "didyouknow"), { recursive: true });
  const config = join(home, "config", "didyouknow", "config.json");
  writeFileSync(config, JSON.stringify({ records }));
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, "config"), XDG_STATE_HOME: join(home, "state") };
  const run = (...args: string[]) => spawnSync(cli, args, { encoding: "utf8", timeout: 10_000, env });
  return { home, repo, git, config, env, run };
}

async function takeQuiz({ home, repo, env, run }: ReturnType<typeof fixture>) {
  const collected = run("collect", repo, "--since", "7d");
  const { head } = JSON.parse(collected.stdout);
  const [commitsPath, quizPath] = [join(home, "commits.json"), join(home, "quiz.json")];
  writeFileSync(commitsPath, collected.stdout);
  writeFileSync(quizPath, JSON.stringify({
    summary: [{ title: "T", detail: "D", commits: [head] }],
    questions: [{ question: "Q", answer: "right", distractors: ["wrong"], explanation: "E", commits: [head] }],
  }));
  const child = spawn(cli, ["serve", commitsPath, quizPath], { env });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  const url = await new Promise<string>((resolve) => child.stdout.on("data", (chunk) => resolve(String(chunk).trim())));
  const page = await (await fetch(url)).text();
  await fetch(url, { method: "POST", headers: { origin: new URL(url).origin }, body: JSON.stringify({ index: 0, option: "right" }) });
  expect(await exited).toBe(0);
  return page;
}

test("serve writes to the chosen folder, and collect and the history read from it", async () => {
  const f = fixture("~/Synced quizzes");
  const folder = join(f.home, "Synced quizzes");
  mkdirSync(folder);
  await takeQuiz(f);
  expect(readdirSync(join(folder, f.git("rev-parse", "HEAD")))).toHaveLength(1);
  expect(existsSync(join(f.home, "state"))).toBe(false);

  expect(f.run("collect", f.repo).stderr).toContain("No new commits");
  expect(await takeQuiz(f)).toContain('"history":[{"startedAt"');
});

test("approving a shared prompt stays on this computer", () => {
  const f = fixture("~/synced");
  mkdirSync(join(f.home, "synced"));
  mkdirSync(join(f.repo, ".didyouknow"));
  writeFileSync(join(f.repo, ".didyouknow", "prompt.md"), "Ask less.");
  expect(f.run("approve", f.repo, createHash("sha256").update("Ask less.").digest("hex")).status).toBe(0);
  expect(readdirSync(join(f.home, "synced"))).toEqual([]);
  expect(existsSync(join(f.home, "state", "didyouknow", "approved"))).toBe(true);
});

test("a folder that is missing or not a full path is an error that names config.json, and nothing is created", () => {
  for (const records of ["~/gone", "relative", "", 1, null, "~/repo/.git/HEAD"]) {
    const f = fixture(records);
    for (const args of [["collect", f.repo], ["serve", join(work, "commits.json"), join(work, "quiz.json")]]) {
      writeFileSync(join(work, "commits.json"), "{}");
      writeFileSync(join(work, "quiz.json"), "{}");
      const result = f.run(...args);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain(f.config);
    }
    expect(f.run("collect", f.repo, "--since", "7d").status).toBe(0);
    expect(existsSync(join(f.home, "gone"))).toBe(false);
    expect(existsSync(join(f.home, "state"))).toBe(false);
  }
});
