import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collect, parseSince } from "../skills/didyouknow/scripts/collect.ts";
import { render } from "../skills/didyouknow/scripts/render.ts";

const cli = join(import.meta.dir, "../skills/didyouknow/scripts/cli.ts");
let repo: string;

function commit(file: string, message: string, date: Date) {
  writeFileSync(join(repo, file), `${message}\n`);
  const env = { ...process.env, GIT_AUTHOR_DATE: date.toISOString(), GIT_COMMITTER_DATE: date.toISOString() };
  execFileSync("git", ["-C", repo, "add", "--", file]);
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "commit", "-qm", message], { env });
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

test("the package and the plugin have the same version", async () => {
  const version = async (path: string) => (await Bun.file(join(import.meta.dir, "..", path)).json()).version;
  expect(await version("package.json")).toBe(await version(".claude-plugin/plugin.json"));
});

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "didyouknow-"));
  execFileSync("git", ["-C", repo, "init", "-q"]);
  commit("old.txt", "old", daysAgo(30));
  commit("中文.txt", "new subject\n\nwhy it changed", daysAgo(1));
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

test("collect returns only commits in range, with body and file stats", () => {
  const { commits } = collect(repo, parseSince("7d"));
  expect(commits).toHaveLength(1);
  expect(commits[0]).toMatchObject({
    subject: "new subject",
    body: "why it changed",
    files: [{ path: "中文.txt", added: 3, deleted: 0 }],
  });
});

test("since accepts durations and dates, and rejects anything else", () => {
  const now = new Date("2026-01-10T12:00:00Z");
  expect(parseSince("2w", now).toISOString()).toBe("2025-12-27T12:00:00.000Z");
  expect(parseSince("2026-01-02", now)).toEqual(new Date(2026, 0, 2));
  for (const bad of ["yesterday", "2026-02-31", "", "99999999999w"]) expect(() => parseSince(bad, now)).toThrow("--since");
});

test("an empty range is an error", () => {
  expect(() => collect(repo, new Date(Date.now() + 1000))).toThrow("No commits");
});

const quiz = (sha: string) => ({
  summary: [{ title: "T", detail: "D", commits: [sha] }],
  questions: [{ question: "Q </script><b>", answer: "right", distractors: ["w1", "w2"], explanation: "E", commits: [sha] }],
});

test("render embeds the quiz without letting content close the script tag", async () => {
  const collection = collect(repo, parseSince("7d"));
  const html = await render(collection, quiz(collection.commits[0]!.sha.slice(0, 7)));
  expect(html.match(/<\/script>/g)).toHaveLength(1);
  expect(html).toContain("\\x3c/script>");
});

test("render rejects commits outside the range and malformed questions", async () => {
  const collection = collect(repo, parseSince("7d"));
  const sha = collection.commits[0]!.sha;
  await expect(render(collection, quiz("deadbeef"))).rejects.toThrow("deadbeef");
  const noDistractors = quiz(sha);
  noDistractors.questions[0]!.distractors = [];
  await expect(render(collection, noDistractors)).rejects.toThrow("questions[0].distractors");
  const duplicate = quiz(sha);
  duplicate.questions[0]!.distractors = ["right"];
  await expect(render(collection, duplicate)).rejects.toThrow("questions[0]");
  const obvious = quiz(sha);
  obvious.questions[0]!.answer = "right, with every detail that only the true option would bother to give";
  await expect(render(collection, obvious)).rejects.toThrow("gives the answer away");
  const uncited = quiz(sha);
  uncited.questions[0]!.commits = [];
  await expect(render(collection, uncited)).rejects.toThrow("questions[0].commits");
});

function printGuide(configHome: string) {
  const result = spawnSync(cli, ["guide"], { encoding: "utf8", env: { ...process.env, XDG_CONFIG_HOME: configHome } });
  expect(result.status).toBe(0);
  return result.stdout;
}

test("guide adds the person's prompt file after the built-in rules, and ignores a blank one", () => {
  const base = printGuide(join(repo, "no-config"));
  const configHome = join(repo, "config");
  const promptPath = join(configHome, "didyouknow", "prompt.md");
  mkdirSync(join(configHome, "didyouknow"), { recursive: true });
  writeFileSync(promptPath, "只考資料格式的變更\n");
  const customised = printGuide(configHome);
  expect(customised).toStartWith(base);
  expect(customised).toEndWith("\n只考資料格式的變更\n");
  writeFileSync(promptPath, " \n");
  expect(printGuide(configHome)).toBe(base);
});

test("the quiz.json example in the guide is accepted by render", async () => {
  const guide = printGuide(join(repo, "no-config"));
  const collection = collect(repo, parseSince("7d"));
  let n = 0;
  const example = guide
    .slice(guide.indexOf("    {\n"), guide.lastIndexOf("    }\n") + 6)
    .replaceAll("<sha>", collection.commits[0]!.sha)
    .replaceAll('"..."', () => `"text ${n++}"`);
  expect(await render(collection, JSON.parse(example))).toStartWith("<!doctype html>");
});

test("CLI pipes collect into render, and fails with a message on bad input", () => {
  const collected = spawnSync(cli, ["collect", repo, "--since", "7d"], { encoding: "utf8" });
  expect(collected.status).toBe(0);
  const commitsPath = join(repo, "commits.json");
  const quizPath = join(repo, "quiz.json");
  writeFileSync(commitsPath, collected.stdout);
  writeFileSync(quizPath, JSON.stringify(quiz(JSON.parse(collected.stdout).commits[0].sha)));
  const rendered = spawnSync(cli, ["render", commitsPath, quizPath], { encoding: "utf8" });
  expect(rendered.status).toBe(0);
  expect(rendered.stdout).toStartWith("<!doctype html>");

  const bad = spawnSync(cli, ["collect", repo, "--since", "soon"], { encoding: "utf8" });
  expect(bad.status).toBe(1);
  expect(bad.stdout).toBe("");
  expect(bad.stderr).toContain("--since");
});
