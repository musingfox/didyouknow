import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collect, type Collection, parseSince } from "../skills/didyouknow/scripts/collect.ts";
import { render } from "../skills/didyouknow/scripts/render.ts";

const cli = join(import.meta.dir, "../skills/didyouknow/scripts/cli.ts");
setDefaultTimeout(60_000);
let repo: string;

function gitIn(directory: string, args: string[], date?: Date) {
  const env = date ? { ...process.env, GIT_AUTHOR_DATE: date.toISOString(), GIT_COMMITTER_DATE: date.toISOString() } : process.env;
  execFileSync("git", ["-C", directory, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { env });
}

function commit(file: string, message: string, date: Date, directory = repo, content = `${message}\n`) {
  writeFileSync(join(directory, file), content);
  gitIn(directory, ["add", "--", file]);
  gitIn(directory, ["commit", "-qm", message], date);
}

/** A repository of its own. */
function history() {
  const directory = mkdtempSync(join(repo, "history-"));
  gitIn(directory, ["init", "-q"]);
  return {
    directory,
    git: (...args: string[]) => gitIn(directory, args),
    commit: (message: string, date: Date, file = message, content?: string) => commit(file, message, date, directory, content),
    collect(...args: string[]): Collection["commits"] {
      const result = spawnSync(cli, ["collect", directory, ...args], { encoding: "utf8" });
      expect(result.status).toBe(0);
      return JSON.parse(result.stdout).commits;
    },
  };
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

test("since accepts durations and dates, and takes anything else for a tag or commit", () => {
  const now = new Date("2026-01-10T12:00:00Z");
  expect(parseSince("2w", now)).toEqual(new Date("2025-12-27T12:00:00.000Z"));
  expect(parseSince("12h", now)).toEqual(new Date("2026-01-10T00:00:00.000Z"));
  expect(parseSince("2026-01-02", now)).toEqual(new Date(2026, 0, 2));
  for (const revision of ["v1.2.0", "1234567d", "2026-02-31"]) expect(parseSince(revision, now)).toEqual({ revision });
});

test("--since a tag or commit covers what came after it, whatever the dates", () => {
  const h = history();
  h.commit("first", new Date("2026-01-02T03:04:05Z"));
  h.git("tag", "light");
  h.git("tag", "-am", "release", "annotated");
  h.commit("dated earlier", new Date("2025-12-01T00:00:00Z"));
  h.commit("last", daysAgo(1));
  const sha = execFileSync("git", ["-C", h.directory, "rev-parse", "light"], { encoding: "utf8" }).trim();
  for (const start of ["light", "annotated", sha, sha.slice(0, 10)]) {
    expect(h.collect("--since", start).map((c) => c.subject)).toEqual(["last", "dated earlier"]);
  }
  expect(collect(h.directory, { revision: "light" }).since).toBe("2026-01-02T03:04:05.000Z");
  expect(() => collect(h.directory, { revision: "HEAD" })).toThrow("since HEAD");
});

test("--since a tag on a release branch leaves out what was backported to it", () => {
  const h = history();
  h.commit("base", daysAgo(5));
  h.git("branch", "release");
  h.commit("fix", daysAgo(4));
  h.git("tag", "fix");
  h.commit("feature", daysAgo(3));
  h.git("checkout", "-q", "release");
  h.commit("release notes", daysAgo(2));
  h.git("cherry-pick", "fix");
  h.git("tag", "v1");
  h.git("checkout", "-q", "-");
  expect(h.collect("--since", "v1").map((c) => c.subject)).toEqual(["feature"]);
});

test("--since refuses what is no period, date, tag or commit", () => {
  for (const bad of ["yesterday", "2026-02-31", "", "99999999999w", "v1..v2", "--all", "--since=x"]) {
    const result = spawnSync(cli, ["collect", repo, `--since=${bad}`], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`a tag or commit in ${repo}, got "${bad}"`);
  }
});

test("a commit is mine by address or name, also through .mailmap, and nobody's when git does not know me", () => {
  const h = history();
  const by = (name: string, email: string) => h.git("commit", "-q", "--allow-empty", `--author=${name} <${email}>`, "-m", `${name} ${email}`);
  by("Me", "ME@work.example");
  by("Me", "1+me@users.noreply.github.com");
  by("Old Me", "old@home.example");
  by("Someone", "someone@work.example");
  h.commit(".mailmap", daysAgo(0), ".mailmap", "Me <me@work.example> <old@home.example>\n");
  const mine = () => {
    const result = spawnSync(cli, ["collect", h.directory, "--since", "7d"], { encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
    expect(result.stderr).toBe("");
    return Object.fromEntries((JSON.parse(result.stdout).commits as Collection["commits"]).map((c) => [c.subject, c.mine]));
  };
  expect(Object.values(mine())).toEqual(Array(5).fill(undefined));
  h.git("config", "user.name", "Me");
  h.git("config", "user.email", "me@work.example");
  const expected = { "Me ME@work.example": true, "Me 1+me@users.noreply.github.com": true, "Old Me old@home.example": true, "Someone someone@work.example": false, ".mailmap": false };
  expect(mine()).toEqual(expected);
  h.git("config", "user.name", "Old Me");
  h.git("config", "user.email", "old@home.example");
  expect(mine()).toEqual(expected);
});

test("an empty range is an error", () => {
  expect(() => collect(repo, new Date(Date.now() + 1000))).toThrow("No commits");
});

const quiz = (sha: string) => ({
  summary: [{ title: "T", detail: "D", commits: [sha] }],
  questions: [{ question: "Q </script><b>", answer: "right", distractors: ["w1", "w2"], explanation: "E", area: "後端", module: "M", commits: [sha] }],
});

test("render embeds the quiz without letting content close the script tag", async () => {
  const collection = collect(repo, parseSince("7d"));
  const html = await render(collection, quiz(collection.commits[0]!.sha.slice(0, 7)));
  expect(html.match(/<\/script>/g)).toHaveLength(1);
  expect(html).toContain("\\x3c/script>");
});

const sha = (tail: string) => "abcdef1".padEnd(40, tail);
const crafted = { repo: "/somewhere/repo", root: sha("0"), head: sha("0"), since: "", until: "", commits: [{ sha: sha("0"), subject: "one" }, { sha: sha("1"), subject: "two" }, { sha: "1234567".padEnd(40, "0"), subject: "three" }] };

function renderCli(input: unknown, collection: unknown = crafted) {
  const directory = mkdtempSync(join(repo, "render-"));
  const [commitsPath, quizPath] = [join(directory, "commits.json"), join(directory, "quiz.json")];
  writeFileSync(commitsPath, JSON.stringify(collection));
  writeFileSync(quizPath, JSON.stringify(input));
  return spawnSync(cli, ["render", commitsPath, quizPath], { encoding: "utf8" });
}

test("render refuses commits it cannot tell apart and quizzes that would show badly", () => {
  const good = quiz(sha("0"));
  const question = (change: object) => ({ ...good, questions: [{ ...good.questions[0]!, ...change }] });
  const summary = (change: object) => ({ ...good, summary: [{ ...good.summary[0]!, ...change }] });
  expect(renderCli(good).status).toBe(0);

  const cases: [input: unknown, message: string][] = [
    [quiz("deadbeef"), '"deadbeef" does not identify one collected commit'],
    [quiz("123456"), "does not identify one collected commit (use at least 7 characters)"],
    [quiz("abcdef1"), '"abcdef1" does not identify one collected commit'],
    [question({ distractors: [] }), "questions[0].distractors must be a non-empty array"],
    [question({ distractors: ["right"] }), "questions[0] has duplicate options"],
    [question({ distractors: ["w1", "w1"] }), "questions[0] has duplicate options"],
    [question({ answer: "right, with every detail that only the true option would bother to give" }), "gives the answer away"],
    [question({ commits: [] }), "questions[0].commits must be a non-empty array"],
    [question({ question: "" }), "questions[0].question must be a non-empty string"],
    [question({ answer: " " }), "questions[0].answer must be a non-empty string"],
    [question({ distractors: ["\n"] }), "questions[0].distractors[0] must be a non-empty string"],
    [question({ explanation: "" }), "questions[0].explanation must be a non-empty string"],
    [question({ area: "Backend" }), "questions[0].area must be one of 前端, 後端, 基礎設施, 資料, 文件, 其他"],
    [question({ module: " " }), "questions[0].module must be a non-empty string"],
    [question({ explanation: 1 }), "questions[0].explanation must be a non-empty string"],
    [summary({ title: "  " }), "summary[0].title must be a non-empty string"],
    [summary({ detail: "" }), "summary[0].detail must be a non-empty string"],
    [{ ...good, summary: [null] }, "summary[0] must be an object"],
    [{ ...good, questions: ["Q"] }, "questions[0] must be an object"],
    [[], "quiz must be an object"],
    [{ ...good, summary: "S" }, "summary must be a non-empty array"],
  ];
  for (const [input, message] of cases) {
    const result = renderCli(input);
    expect(result.stderr).toContain(message);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
  }
});

test("text from commits and the quiz reaches the page as it was written, with nothing the browser reads as markup", () => {
  const hostile = "<!--<script> $& $$ $` $' </script>";
  const collection = { ...crafted, commits: [{ sha: sha("0"), subject: hostile }] };
  const input = quiz(sha("0"));
  input.questions[0]!.question = hostile;
  const result = renderCli(input, collection);
  expect(result.status).toBe(0);
  const data = /^const data = (.*);$/m.exec(result.stdout)![1]!;
  expect(data).not.toContain("<");
  // Read as the browser reads it, script escapes included.
  // oxlint-disable-next-line typescript/no-implied-eval
  const [first] = new Function(`return ${data}`)().questions;
  expect(first.question).toBe(hostile);
  expect(first.commits[0].subject).toBe(hostile);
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

test("collect keeps a newer commit that sits behind an older-dated one", () => {
  const skewed = history();
  skewed.commit("before", daysAgo(2));
  skewed.commit("skewed", daysAgo(30));
  skewed.commit("after", daysAgo(1));
  expect(skewed.collect("--since", "7d").map((c) => c.subject)).toEqual(["after", "before"]);
});

test("--since takes hours and dates, and refuses a day the calendar does not have", () => {
  const h = history();
  h.commit("two days ago", daysAgo(2));
  h.commit("just now", new Date());
  expect(h.collect("--since", "12h").map((c) => c.subject)).toEqual(["just now"]);
  expect(h.collect("--since", daysAgo(5).toLocaleDateString("sv-SE")).map((c) => c.subject)).toEqual(["just now", "two days ago"]);
  const bad = spawnSync(cli, ["collect", h.directory, "--since", "2026-02-31"], { encoding: "utf8" });
  expect(bad.status).toBe(1);
  expect(bad.stderr).toContain("--since");
});

test("collect lists a renamed file under its plain paths, and counts no lines in a binary one", () => {
  const h = history();
  h.commit("start", daysAgo(3), "old name");
  h.git("mv", "old name", "new name");
  h.git("commit", "-qm", "rename");
  h.commit("binary", new Date(), "image", "\0\x01\0");
  const [binary, rename] = h.collect("--since", "7d");
  expect(binary!.files).toEqual([{ path: "image", added: null, deleted: null }]);
  expect(rename!.files.map((f) => f.path).sort()).toEqual(["new name", "old name"]);
});

test("collect without a repository takes the one it is run in", () => {
  const result = spawnSync(cli, ["collect", "--since", "7d"], { encoding: "utf8", cwd: repo });
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout).commits[0].subject).toBe("new subject");
});

test("a command line that is not one of the usage lines prints them and exits 1", () => {
  const help = spawnSync(cli, ["--help"], { encoding: "utf8" });
  expect(help.status).toBe(0);
  expect(help.stdout).toStartWith("Usage:");
  expect(spawnSync(cli, ["-h"], { encoding: "utf8" }).stdout).toBe(help.stdout);

  for (const args of [
    [], ["unknown"], ["guide", "a", "b"], ["guide", "--since", "7d"], ["approve", repo], ["approve", repo, "hash", "--since", "7d"],
    ["collect", "a", "b"], ["render", "a"], ["render", "a", "b", "--since", "7d"], ["serve", "a"], ["serve", "a", "b", "--since", "7d"],
  ]) {
    const result = spawnSync(cli, args, { encoding: "utf8", cwd: repo });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(help.stdout);
  }
});

test("a file that cannot be read is named", () => {
  const missing = join(repo, "no-such.json");
  const result = spawnSync(cli, ["render", missing, missing], { encoding: "utf8" });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(`Cannot read ${missing}`);
});

test("a prompt file that cannot be read is an error, not a guide without it", () => {
  const configHome = mkdtempSync(join(repo, "unreadable-"));
  mkdirSync(join(configHome, "didyouknow", "prompt.md"), { recursive: true });
  const result = spawnSync(cli, ["guide"], { encoding: "utf8", env: { ...process.env, XDG_CONFIG_HOME: configHome } });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("EISDIR");
});
