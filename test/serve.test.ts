import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collect, parseSince, type Collection } from "../skills/didyouknow/scripts/collect.ts";
import { render } from "../skills/didyouknow/scripts/render.ts";
import { serve } from "../skills/didyouknow/scripts/serve.ts";

const cli = join(import.meta.dir, "../skills/didyouknow/scripts/cli.ts");
let work: string;
let repo: string;
let collection: Collection;
let quiz: { summary: unknown[]; questions: unknown[] };

const git = (...args: string[]) =>
  execFileSync("git", ["-C", repo, "-c", "user.name=Person", "-c", "user.email=person@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" }).trim();

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "didyouknow-serve-"));
  repo = join(work, "repo");
  execFileSync("git", ["init", "-q", repo]);
  git("commit", "-q", "--allow-empty", "-m", "first");
  git("commit", "-q", "--allow-empty", "-m", "second");
  collection = collect(repo, parseSince("7d"));
  const commits = [collection.head.slice(0, 7)];
  quiz = {
    summary: [{ title: "T", detail: "D", commits }],
    questions: ["one", "two"].map((question) => ({ question, answer: "right", distractors: ["wrong"], explanation: "E", commits })),
  };
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

const stateDir = () => mkdtempSync(join(work, "state-"));

function records(state: string) {
  const directory = join(state, collection.root!);
  return existsSync(directory) ? readdirSync(directory).sort().map((name) => join(directory, name)) : [];
}
const read = (state: string) => JSON.parse(readFileSync(records(state)[0]!, "utf8"));

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: "POST", headers: { origin: new URL(url).origin, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

// fetch does not let a caller set Host.
const statusWithHost = (url: string, host: string) =>
  new Promise<number>((resolve, reject) => request(url, { headers: { host } }, (response) => resolve(response.resume().statusCode!)).on("error", reject).end());

test("collect reports head and root, picking the smallest root, and null for a shallow clone", async () => {
  expect(collection.head).toBe(git("rev-parse", "HEAD"));
  expect(collection.root).toBe(git("rev-list", "--max-parents=0", "HEAD"));

  const merged = join(work, "two-roots");
  execFileSync("git", ["clone", "-q", repo, merged]);
  const inMerged = (...args: string[]) => execFileSync("git", ["-C", merged, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8" }).trim();
  const other = inMerged("commit-tree", "-m", "other root", inMerged("mktree"));
  inMerged("merge", "-q", "--allow-unrelated-histories", "-m", "join", other);
  expect(collect(merged, parseSince("7d")).root).toBe([collection.root!, other].sort()[0]!);

  const shallow = join(work, "shallow");
  execFileSync("git", ["clone", "-q", "--depth", "1", `file://${repo}`, shallow]);
  const collected = collect(shallow, parseSince("7d"));
  expect(collected.root).toBeNull();
  const shallowQuiz = structuredClone(quiz);
  expect(await render(collected, shallowQuiz)).toStartWith("<!doctype html>");
  await expect(serve(collected, shallowQuiz, stateDir())).rejects.toThrow(/shallow.*render/);
});

test("the CLI prints one URL, records each answer as it arrives, and exits once the quiz is finished", async () => {
  const commitsPath = join(work, "commits.json");
  const quizPath = join(work, "quiz.json");
  writeFileSync(commitsPath, JSON.stringify(collection));
  writeFileSync(quizPath, JSON.stringify(quiz));
  const state = stateDir();
  const child = spawn(cli, ["serve", commitsPath, quizPath], { env: { ...process.env, XDG_STATE_HOME: state, XDG_CONFIG_HOME: work } });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  let out = "";
  const url = await new Promise<string>((resolve) => child.stdout.on("data", (chunk) => (out += chunk).includes("\n") && resolve(out.trim())));
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f-]{36}$/);
  const directory = join(state, "didyouknow");
  expect(await (await fetch(url)).text()).toContain('"record":true');
  expect(records(directory)).toEqual([]);

  expect((await post(url, { index: 0, option: "wrong" })).status).toBe(204);
  expect(read(directory)).toMatchObject({
    version: 1,
    finishedAt: null,
    repo,
    root: collection.root,
    head: collection.head,
    since: collection.since,
    until: collection.until,
    questions: [
      { question: "one", answer: "right", chosen: "wrong", correct: false, commits: [collection.head], explanation: "E", distractors: ["wrong"] },
      { question: "two", answer: "right", chosen: null, correct: null, commits: [collection.head] },
    ],
  });

  expect((await post(url, { index: 1, option: "right" })).status).toBe(204);
  expect(await exited).toBe(0);
  const record = read(directory);
  expect(record.finishedAt >= record.startedAt).toBe(true);
  expect(record.questions[1]).toMatchObject({ chosen: "right", correct: true });
  expect(readFileSync(records(directory)[0]!, "utf8")).not.toMatch(/Person|person@/);
  expect(records(directory)).toHaveLength(1);
  expect(out.trim()).toBe(url);
});

test("each run gets its own file, named in start order", async () => {
  const state = stateDir();
  for (let run = 0; run < 2; run++) {
    await post(await serve(collection, quiz, state, 200), { index: 0, option: "right" });
    await Bun.sleep(5);
  }
  const [first, second] = records(state).map((path) => JSON.parse(readFileSync(path, "utf8")));
  expect(first.startedAt < second.startedAt).toBe(true);
});

test("only the served page can write, and only a choice the quiz offers", async () => {
  const state = stateDir();
  const url = await serve(collection, quiz, state, 500);
  const { origin, host, port } = new URL(url);
  const good = { index: 0, option: "right" };

  expect((await post(`${origin}/guess`, good)).status).toBe(404);
  expect((await post(url, good, { origin: "http://evil.example" })).status).toBe(403);
  expect((await post(url, good, { origin: "null" })).status).toBe(403);
  expect((await fetch(url, { method: "POST", body: JSON.stringify(good) })).status).toBe(403);
  expect(await statusWithHost(url, `localhost:${port}`)).toBe(403);
  expect(await statusWithHost(url, host)).toBe(200);
  for (const bad of ["not json", null, { index: 2, option: "right" }, { index: "0", option: "right" }, { index: "length", option: "right" }, { index: 0, option: "other" }, { index: 0 }]) {
    expect((await post(url, bad)).status).toBe(400);
  }
  expect((await post(url, { ...good, padding: "x".repeat(70_000) })).status).toBe(413);
  expect(records(state)).toEqual([]);

  expect((await post(url, good)).status).toBe(204);
  expect((await post(url, good)).status).toBe(204);
  expect((await post(url, { index: 0, option: "wrong" })).status).toBe(409);
  expect(read(state).questions[0].chosen).toBe("right");
});

test("我不知道 is an answer that counts as not known, and it stands like any other", async () => {
  const state = stateDir();
  const url = await serve(collection, quiz, state, 500);

  expect((await post(url, { index: 1, option: null })).status).toBe(204);
  expect(read(state)).toMatchObject({ finishedAt: null, questions: [{ chosen: null, correct: null }, { chosen: null, correct: false }] });
  expect((await post(url, { index: 1, option: null })).status).toBe(204);
  expect((await post(url, { index: 1, option: "right" })).status).toBe(409);

  expect((await post(url, { index: 0, option: "right" })).status).toBe(204);
  const record = read(state);
  expect(record.finishedAt).not.toBeNull();
  expect(record.questions).toMatchObject([{ chosen: "right", correct: true }, { chosen: null, correct: false }]);
});

test("a chosen option is not replaced by 我不知道, and a quiz of skips still finishes", async () => {
  const state = stateDir();
  const url = await serve(collection, quiz, state, 500);
  expect((await post(url, { index: 0, option: "wrong" })).status).toBe(204);
  expect((await post(url, { index: 0, option: null })).status).toBe(409);
  expect((await post(url, { index: 1, option: null })).status).toBe(204);
  expect(read(state).finishedAt).not.toBeNull();
  await expect(fetch(url)).rejects.toThrow();
});

test("a failed save is reported to the page, and the next one can still succeed", async () => {
  const state = stateDir();
  const url = await serve(collection, quiz, state, 500);
  const directory = join(state, collection.root!);
  chmodSync(directory, 0o500);
  expect((await post(url, { index: 0, option: "right" })).status).toBe(500);
  chmodSync(directory, 0o700);
  expect(records(state)).toEqual([]);
  expect((await post(url, { index: 1, option: "right" })).status).toBe(204);
});

test("the server stops after the idle time, counted from the last request", async () => {
  const url = await serve(collection, quiz, stateDir(), 300);
  for (let i = 0; i < 3; i++) {
    await Bun.sleep(150);
    expect((await fetch(url)).status).toBe(200);
  }
  await Bun.sleep(500);
  await expect(fetch(url)).rejects.toThrow();
});

test("an unwritable state directory or an invalid quiz exits 1 before any URL", () => {
  const commitsPath = join(work, "commits.json");
  const quizPath = join(work, "bad-quiz.json");
  const notADirectory = join(work, "file");
  writeFileSync(commitsPath, JSON.stringify(collection));
  writeFileSync(notADirectory, "");
  const run = (content: unknown, state: string) => {
    writeFileSync(quizPath, JSON.stringify(content));
    return spawnSync(cli, ["serve", commitsPath, quizPath], { encoding: "utf8", timeout: 10_000, env: { ...process.env, XDG_STATE_HOME: state, XDG_CONFIG_HOME: work } });
  };
  for (const [content, state, message] of [[quiz, notADirectory, "Cannot write records"], [{ summary: [] }, stateDir(), "summary"]] as const) {
    const result = run(content, state);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(message);
  }
});

test("render stays an offline page that records nothing", async () => {
  const html = await render(collection, quiz);
  expect(html).toContain('"record":false');
  expect(dataIn(html)).not.toHaveProperty("history");
});

// Read as the browser reads it, script escapes included.
// oxlint-disable-next-line typescript/no-implied-eval
const dataIn = (html: string) => new Function(`return ${/^const data = (.*);$/m.exec(html)![1]}`)();

function writeRecord(state: string, name: string, record: unknown) {
  const directory = join(state, collection.root!);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, name);
  writeFileSync(path, typeof record === "string" ? record : JSON.stringify(record));
  return path;
}

const oldRecord = (startedAt: string, finishedAt: string | null, questions: unknown[]) =>
  ({ version: 1, startedAt, finishedAt, repo, root: collection.root, head: collection.head, since: collection.since, until: collection.until, questions });

test("the page holds the earlier quizzes, newest first, with the answered questions only", async () => {
  const state = stateDir();
  const first = await serve(collection, quiz, state, 500);
  expect(dataIn(await (await fetch(first)).text()).history).toEqual([]);

  await post(first, { index: 0, option: "wrong" });
  const [path] = records(state);
  const recorded = readFileSync(path!, "utf8");
  const old = { question: "old", answer: "a</script><b>", chosen: null, correct: false, commits: [collection.head] };
  writeRecord(state, "z.json", oldRecord("2020-01-02T00:00:00.000Z", "2020-01-02T00:01:00.000Z", [old]));
  writeRecord(state, "a.json", oldRecord("2021-01-02T00:00:00.000Z", null, [{ ...old, question: "UNANSWERED", correct: null }]));

  const html = await (await fetch(await serve(collection, quiz, state, 500))).text();
  expect(dataIn(html).history).toEqual([
    { startedAt: JSON.parse(recorded).startedAt, total: 2, questions: [{ question: "one", answer: "right", chosen: "wrong", correct: false, explanation: "E", distractors: ["wrong"] }] },
    { startedAt: "2020-01-02T00:00:00.000Z", total: 1, questions: [{ question: "old", answer: "a</script><b>", chosen: null, correct: false }] },
  ]);
  expect(html).not.toContain("UNANSWERED");
  expect(html.match(/<\/script>/g)).toHaveLength(1);
  expect(readFileSync(path!, "utf8")).toBe(recorded);
  expect(() => collect(repo, { stateDir: state })).toThrow("since the quiz of");
});

test("a record that is broken or not one is left out and named on stderr, and the quiz still runs", async () => {
  const state = stateDir();
  const directory = join(state, "didyouknow");
  const good = { question: "good", answer: "a", chosen: "a", correct: true, commits: [] };
  writeRecord(directory, "good.json", oldRecord("2020-01-02T00:00:00.000Z", null, [good]));
  const broken = ["{", "null", {}, oldRecord("not a date", null, [good]), oldRecord("2020-01-02T00:00:00.000Z", null, [{ ...good, explanation: 1 }]), oldRecord("2020-01-02T00:00:00.000Z", null, [null])]
    .map((record, n) => writeRecord(directory, `broken-${n}.json`, record));
  const folder = join(directory, collection.root!, "folder.json");
  mkdirSync(folder);

  const commitsPath = join(work, "history-commits.json");
  const quizPath = join(work, "history-quiz.json");
  writeFileSync(commitsPath, JSON.stringify(collection));
  writeFileSync(quizPath, JSON.stringify(quiz));
  const child = spawn(cli, ["serve", commitsPath, quizPath], { env: { ...process.env, XDG_STATE_HOME: state, XDG_CONFIG_HOME: work } });
  let err = "";
  child.stderr.on("data", (chunk) => (err += chunk));
  const closed = new Promise((resolve) => child.on("close", resolve));
  const url = await new Promise<string>((resolve) => child.stdout.on("data", (chunk) => resolve(String(chunk).trim())));
  expect(dataIn(await (await fetch(url)).text()).history).toMatchObject([{ questions: [{ question: "good" }] }]);
  for (const index of [0, 1]) expect((await post(url, { index, option: "right" })).status).toBe(204);
  expect(await closed).toBe(0);
  for (const path of [...broken, folder]) expect(err).toContain(path);
  expect(err).not.toContain("good.json");
});
