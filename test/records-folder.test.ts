import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "../skills/didyouknow/scripts/cli.ts");
setDefaultTimeout(60_000);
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
  const run = (...args: string[]) => spawnSync(cli, args, { encoding: "utf8", timeout: 60_000, env });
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
  let out = "";
  const url = await new Promise<string>((resolve) =>
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (out.includes("\n")) resolve(out.slice(0, out.indexOf("\n")));
    }));
  const page = await (await fetch(url)).text();
  await fetch(url, { method: "POST", headers: { origin: new URL(url).origin }, body: JSON.stringify({ index: 0, option: "right" }) });
  await fetch(url, { method: "POST", headers: { origin: new URL(url).origin }, body: JSON.stringify({ leave: true }) });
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

test("a config.json that is not a JSON object is an error, and is left as it was", () => {
  for (const content of ['"claude"', "123", "null", "[]", "{"]) {
    const f = fixture("~/unused");
    writeFileSync(f.config, content);
    const result = f.run("collect", f.repo);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`Cannot read ${f.config}`);
    expect(readFileSync(f.config, "utf8")).toBe(content);
  }
});

test("another user's home, as in ~name, is not taken for the person's own", () => {
  const f = fixture("~alice/quizzes");
  const result = f.run("collect", f.repo);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("must be a folder's full path");
});

test("without the XDG variables, the config and the records are under the home folder", async () => {
  const f = fixture(undefined);
  delete (f.env as NodeJS.ProcessEnv).XDG_CONFIG_HOME;
  delete (f.env as NodeJS.ProcessEnv).XDG_STATE_HOME;
  const help = f.run("--help").stdout;
  expect(help).toContain(join(f.home, ".config", "didyouknow", "config.json"));
  await takeQuiz(f);
  expect(readdirSync(join(f.home, ".local", "state", "didyouknow", f.git("rev-parse", "HEAD")))).toHaveLength(1);
});
