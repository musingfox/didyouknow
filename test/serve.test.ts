import { afterAll, afterEach, beforeAll, expect, jest, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { collect, parseSince, type Collection } from "../skills/didyouknow/scripts/collect.ts";
import { render } from "../skills/didyouknow/scripts/render.ts";
import { serve } from "../skills/didyouknow/scripts/serve.ts";

const cli = join(import.meta.dir, "../skills/didyouknow/scripts/cli.ts");
const serveModule = join(import.meta.dir, "../skills/didyouknow/scripts/serve.ts");
setDefaultTimeout(60_000);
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
  git("config", "user.name", "Person");
  git("config", "user.email", "person@example.com");
  git("commit", "-q", "--allow-empty", "-m", "first");
  git("commit", "-q", "--allow-empty", "-m", "second");
  collection = collect(repo, parseSince("7d"));
  const commits = [collection.head.slice(0, 7)];
  quiz = {
    summary: [{ title: "T", detail: "D", commits }],
    questions: ["one", "two"].map((question) => ({ question, answer: "right", distractors: ["wrong"], explanation: "E", area: "後端", module: "M", commits })),
  };
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

const stateDir = () => mkdtempSync(join(work, "state-"));
const recordsIn = (state: string) => join(state, "didyouknow", collection.root!);

function records(state: string) {
  const directory = recordsIn(state);
  return existsSync(directory) ? readdirSync(directory).sort().map((name) => join(directory, name)) : [];
}
const read = (state: string) => JSON.parse(readFileSync(records(state)[0]!, "utf8"));

function inputs(commits: unknown = collection, content: unknown = quiz) {
  const directory = mkdtempSync(join(work, "input-"));
  const paths = [join(directory, "commits.json"), join(directory, "quiz.json")] as const;
  writeFileSync(paths[0], JSON.stringify(commits));
  writeFileSync(paths[1], JSON.stringify(content));
  return paths;
}

const envFor = (state: string) => ({ ...process.env, XDG_STATE_HOME: state, XDG_CONFIG_HOME: work });

const children: ChildProcess[] = [];
afterEach(() => {
  for (const child of children.splice(0)) child.kill();
});

/** A server in a process of its own, once it has printed its URL. */
async function started(command: string, args: string[], env: NodeJS.ProcessEnv) {
  const child = spawn(command, args, { env });
  children.push(child);
  let out = "";
  let err = "";
  child.stderr.on("data", (chunk) => (err += chunk));
  const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
  const url = await new Promise<string>((resolve, reject) => {
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (out.includes("\n")) resolve(out.slice(0, out.indexOf("\n")));
    });
    void exited.then((code) => reject(new Error(`exited ${code} before any URL: ${err}`)));
  });
  return { url, exited, stdout: () => out, stderr: () => err };
}

const start = (state: string) => started(cli, ["serve", ...inputs()], envFor(state));

const post = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url, { method: "POST", headers: { origin: new URL(url).origin, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });

// fetch does not let a caller set Host.
const statusWithHost = (url: string, host: string) =>
  new Promise<number>((resolve, reject) => request(url, { headers: { host } }, (response) => resolve(response.resume().statusCode!)).on("error", reject).end());

test("collect reports head and root, picking the smallest root, and null for a shallow clone", async () => {
  expect(collection.head).toBe(git("rev-parse", "HEAD"));
  expect(collection.root).toBe(git("rev-list", "--max-parents=0", "HEAD"));

  const merged = join(work, "two-roots");
  execFileSync("git", ["init", "-q", merged]);
  const inMerged = (date: number, ...args: string[]) =>
    execFileSync("git", ["-C", merged, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], {
      encoding: "utf8",
      input: "",
      env: { ...process.env, GIT_COMMITTER_DATE: new Date(date).toISOString() },
    }).trim();
  const now = Date.now();
  const tree = inMerged(now, "mktree");
  const newer = inMerged(now - 3_600_000, "commit-tree", "-m", "newer root", tree);
  // git lists the newer root first, so only sorting can pick a smaller, older one.
  let older = newer;
  for (let n = 0; older >= newer; n++) older = inMerged(now - 7_200_000, "commit-tree", "-m", `older root ${n}`, tree);
  inMerged(now, "update-ref", "HEAD", inMerged(now, "commit-tree", "-m", "join", "-p", newer, "-p", older, tree));
  expect(inMerged(now, "rev-list", "--max-parents=0", "HEAD").split("\n")[0]).toBe(newer);
  expect(collect(merged, parseSince("7d")).root).toBe(older);

  const shallow = join(work, "shallow");
  execFileSync("git", ["clone", "-q", "--depth", "1", `file://${repo}`, shallow]);
  const collected = collect(shallow, parseSince("7d"));
  expect(collected.root).toBeNull();
  const shallowQuiz = structuredClone(quiz);
  expect(await render(collected, shallowQuiz)).toStartWith("<!doctype html>");
  await expect(serve(collected, shallowQuiz, stateDir())).rejects.toThrow(/shallow.*render/);
});

test("the CLI prints one URL, records each answer as it arrives, and exits once the quiz is finished", async () => {
  const state = stateDir();
  const { url, exited, stdout } = await start(state);
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f-]{36}$/);
  expect(await (await fetch(url)).text()).toContain('"record":true');
  expect(records(state)).toEqual([]);

  expect((await post(url, { index: 0, option: "wrong" })).status).toBe(204);
  expect(read(state)).toMatchObject({
    version: 1,
    finishedAt: null,
    repo,
    root: collection.root,
    head: collection.head,
    since: collection.since,
    until: collection.until,
    questions: [
      { question: "one", answer: "right", chosen: "wrong", correct: false, commits: [collection.head], explanation: "E", distractors: ["wrong"], area: "後端", module: "M" },
      { question: "two", answer: "right", chosen: null, correct: null, commits: [collection.head] },
    ],
  });

  expect((await post(url, { index: 1, option: "right" })).status).toBe(204);
  expect(await exited).toBe(0);
  const record = read(state);
  expect(record.finishedAt >= record.startedAt).toBe(true);
  expect(record.questions[1]).toMatchObject({ chosen: "right", correct: true });
  expect(readFileSync(records(state)[0]!, "utf8")).not.toMatch(/Person|person@/);
  expect(records(state)).toHaveLength(1);
  expect(stdout()).toBe(`${url}\n`);
});

test("each run gets its own file, named in start order", async () => {
  const state = stateDir();
  for (let run = 0; run < 2; run++) {
    await post((await start(state)).url, { index: 0, option: "right" });
  }
  const [first, second] = records(state).map((path) => JSON.parse(readFileSync(path, "utf8")));
  expect(first.startedAt < second.startedAt).toBe(true);
});

test("a save puts a new file in place and leaves the old one whole", async () => {
  const state = stateDir();
  const { url } = await start(state);
  await post(url, { index: 0, option: "right" });
  const [path] = records(state);
  const before = readFileSync(path!, "utf8");
  const held = join(state, "held");
  linkSync(path!, held);
  expect((await post(url, { index: 1, option: "right" })).status).toBe(204);
  expect(readFileSync(held, "utf8")).toBe(before);
  expect(readFileSync(path!, "utf8")).not.toBe(before);
  expect(records(state)).toEqual([path!]);
});

test("a request is refused unless it comes from the served page, with a method and a choice the quiz offers", async () => {
  const state = stateDir();
  const { url, exited } = await start(state);
  const { origin, host, port, pathname } = new URL(url);
  const good = { index: 0, option: "right" };
  const evil = { origin: "http://evil.example" };

  for (const path of ["/", "/guess", `${pathname}x`]) {
    expect((await fetch(`${origin}${path}`)).status).toBe(404);
    expect((await post(`${origin}${path}`, good)).status).toBe(404);
  }
  expect((await fetch(url, { headers: evil })).status).toBe(403);
  expect((await post(url, good, evil)).status).toBe(403);
  expect((await post(url, good, { origin: "null" })).status).toBe(403);
  expect((await fetch(url, { method: "POST", body: JSON.stringify(good) })).status).toBe(403);
  expect(await statusWithHost(url, `localhost:${port}`)).toBe(403);
  expect(await statusWithHost(url, host)).toBe(200);
  for (const method of ["PUT", "DELETE", "PATCH"]) {
    expect((await fetch(url, { method, headers: { origin }, body: JSON.stringify(good) })).status).toBe(405);
  }
  for (const bad of ["not json", null, { index: 2, option: "right" }, { index: "0", option: "right" }, { index: "length", option: "right" }, { index: 0, option: "other" }, { index: 0, option: 1 }, { index: 0 }]) {
    expect((await post(url, bad)).status).toBe(400);
  }
  expect((await post(url, { ...good, padding: "x".repeat(70_000) })).status).toBe(413);
  expect(records(state)).toEqual([]);

  expect((await post(url, good)).status).toBe(204);
  expect((await post(url, good)).status).toBe(204);
  expect((await post(url, { index: 0, option: "wrong" })).status).toBe(409);
  expect(read(state).questions[0].chosen).toBe("right");
  // Finished, so that the server ends by itself: a killed process reports no coverage.
  expect((await post(url, { index: 1, option: "right" })).status).toBe(204);
  expect(await exited).toBe(0);
});

const lan = Object.values(networkInterfaces()).flat().find((i) => i?.family === "IPv4" && !i.internal)?.address;

test.skipIf(!lan)("the server cannot be reached on the computer's network address", async () => {
  const { url } = await start(stateDir());
  const reached = await new Promise<boolean>((resolve) => {
    const socket = connect(Number(new URL(url).port), lan);
    socket.on("connect", () => {
      resolve(true);
      socket.destroy();
    });
    socket.on("error", () => resolve(false));
  });
  expect(reached).toBe(false);
});

test("我不知道 is an answer that counts as not known, and it stands like any other", async () => {
  const state = stateDir();
  const { url } = await start(state);

  expect((await post(url, { index: 1, option: null })).status).toBe(204);
  expect(read(state)).toMatchObject({ finishedAt: null, questions: [{ chosen: null, correct: null }, { chosen: null, correct: false }] });
  expect((await post(url, { index: 1, option: null })).status).toBe(204);
  expect((await post(url, { index: 1, option: "right" })).status).toBe(409);

  expect((await post(url, { index: 0, option: "right" })).status).toBe(204);
  const record = read(state);
  expect(record.finishedAt).not.toBeNull();
  expect(record.questions).toMatchObject([{ chosen: "right", correct: true }, { chosen: null, correct: false }]);
});

test("while its page is open, an answered question can be marked as wrong and unmarked, and the answer stays", async () => {
  const state = stateDir();
  const { url, exited } = await start(state);
  const watch = () => {
    const page = new AbortController();
    fetch(url, { method: "POST", headers: { origin: new URL(url).origin }, body: JSON.stringify({ watch: true }), signal: page.signal }).catch(() => {});
    return page;
  };
  const reloaded = watch();
  const page = watch();
  expect((await post(url, { index: 0, disputed: true })).status).toBe(400);
  expect((await post(url, { index: 0, option: "wrong" })).status).toBe(204);
  expect((await post(url, { index: 0, disputed: "yes" })).status).toBe(400);
  reloaded.abort();
  expect((await post(url, { index: 1, option: "right" })).status).toBe(204);

  for (const index of [0, 1]) expect((await post(url, { index, disputed: true })).status).toBe(204);
  expect((await post(url, { index: 1, disputed: false })).status).toBe(204);
  page.abort();
  expect(await exited).toBe(0);
  const { questions } = read(state);
  expect(questions[0]).toMatchObject({ chosen: "wrong", correct: false, disputed: true });
  expect(questions[1]).not.toHaveProperty("disputed");

  const next = await (await fetch((await start(state)).url)).text();
  expect(dataIn(next).history[0].questions).toMatchObject([{ correct: false, disputed: true }, { correct: true }]);
});

test("a chosen option is not replaced by 我不知道, and a quiz of skips still finishes", async () => {
  const state = stateDir();
  const { url, exited } = await start(state);
  expect((await post(url, { index: 0, option: "wrong" })).status).toBe(204);
  expect((await post(url, { index: 0, option: null })).status).toBe(409);
  expect((await post(url, { index: 1, option: null })).status).toBe(204);
  expect(read(state).finishedAt).not.toBeNull();
  expect(await exited).toBe(0);
  await expect(fetch(url)).rejects.toThrow();
});

test("a failed save is reported to the page, and the next one saves both answers", async () => {
  const state = stateDir();
  const { url, stderr, exited } = await start(state);
  chmodSync(recordsIn(state), 0o500);
  expect((await post(url, { index: 0, option: "right" })).status).toBe(500);
  chmodSync(recordsIn(state), 0o700);
  expect(records(state)).toEqual([]);
  expect((await post(url, { index: 1, option: "wrong" })).status).toBe(204);
  expect(await exited).toBe(0);
  expect(read(state).questions).toMatchObject([{ chosen: "right", correct: true }, { chosen: "wrong", correct: false }]);
  expect(stderr()).toContain(`Cannot save ${records(state)[0]}`);
});

test("a server nobody asks anything ends by itself once the idle time has passed", async () => {
  const script = `
    import { readFileSync } from "node:fs";
    import { serve } from ${JSON.stringify(serveModule)};
    const [commits, quiz] = process.argv.slice(1, 3).map((path) => JSON.parse(readFileSync(path, "utf8")));
    console.log(await serve(commits, quiz, process.argv[3], { idleMs: 100 }));
  `;
  const { url, exited } = await started("node", ["--input-type=module", "-e", script, ...inputs(), stateDir()], process.env);
  expect(await exited).toBe(0);
  await expect(fetch(url)).rejects.toThrow();
});

test("the idle time is counted from the last request", async () => {
  jest.useFakeTimers();
  try {
    const url = await serve(collection, quiz, stateDir(), { idleMs: 1000 });
    for (let i = 0; i < 3; i++) {
      jest.advanceTimersByTime(900);
      expect((await fetch(url)).status).toBe(200);
    }
    jest.advanceTimersByTime(1001);
    await expect(fetch(url)).rejects.toThrow();
  } finally {
    jest.useRealTimers();
  }
});

test("an unwritable state directory, an invalid quiz or commits without a usable root exit 1 before any URL", () => {
  const notADirectory = join(work, "file");
  writeFileSync(notADirectory, "");
  const outside = mkdtempSync(join(work, "outside-"));
  const escaping = join(outside, "a", "b");
  const cases: [commits: unknown, content: unknown, state: string, message: string][] = [
    [collection, quiz, notADirectory, "Cannot write records"],
    [collection, { summary: [] }, stateDir(), "summary"],
    [{ ...collection, root: "../.." }, quiz, escaping, "no root commit"],
    [{ ...collection, root: null }, quiz, stateDir(), "shallow clone"],
  ];
  for (const [commits, content, state, message] of cases) {
    const result = spawnSync(cli, ["serve", ...inputs(commits, content)], { encoding: "utf8", timeout: 60_000, env: envFor(state) });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(message);
  }
  expect(readdirSync(outside)).toEqual([]);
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
  const directory = recordsIn(state);
  mkdirSync(directory, { recursive: true });
  const path = join(directory, name);
  writeFileSync(path, typeof record === "string" ? record : JSON.stringify(record));
  return path;
}

const oldRecord = (startedAt: string, finishedAt: string | null, questions: unknown[]) =>
  ({ version: 1, startedAt, finishedAt, repo, root: collection.root, head: collection.head, since: collection.since, until: collection.until, questions });

test("the page holds the earlier quizzes, newest first, with the answered questions only", async () => {
  const state = stateDir();
  const { url: first } = await start(state);
  expect(dataIn(await (await fetch(first)).text()).history).toEqual([]);

  await post(first, { index: 0, option: "wrong" });
  const [path] = records(state);
  const recorded = readFileSync(path!, "utf8");
  const old = { question: "old", answer: "a</script><b>", chosen: null, correct: false, commits: [collection.head] };
  writeRecord(state, "z.json", oldRecord("2020-01-02T00:00:00.000Z", "2020-01-02T00:01:00.000Z", [old]));
  writeRecord(state, "a.json", oldRecord("2021-01-02T00:00:00.000Z", null, [{ ...old, question: "UNANSWERED", correct: null }]));

  const html = await (await fetch((await start(state)).url)).text();
  expect(dataIn(html).history).toEqual([
    { startedAt: JSON.parse(recorded).startedAt, total: 2, questions: [{ question: "one", answer: "right", chosen: "wrong", correct: false, explanation: "E", distractors: ["wrong"], area: "後端", module: "M", mine: true }] },
    { startedAt: "2020-01-02T00:00:00.000Z", total: 1, questions: [{ question: "old", answer: "a</script><b>", chosen: null, correct: false }] },
  ]);
  expect(html).not.toContain("UNANSWERED");
  expect(html.match(/<\/script>/g)).toHaveLength(1);
  expect(readFileSync(path!, "utf8")).toBe(recorded);
  expect(() => collect(repo, { stateDir: join(state, "didyouknow") })).toThrow("since the quiz of");
});

test("a record that is broken or not one is left out and named on stderr, and the quiz still runs", async () => {
  const state = stateDir();
  const good = { question: "good", answer: "a", chosen: "a", correct: true, commits: [] };
  writeRecord(state, "good.json", oldRecord("2020-01-02T00:00:00.000Z", null, [good]));
  writeRecord(state, "unanswered.json", oldRecord("2021-01-02T00:00:00.000Z", null, [{ ...good, correct: null }]));
  const broken = ["{", "null", {}, oldRecord("not a date", null, [good]), oldRecord("2020-01-02T00:00:00.000Z", null, [{ ...good, explanation: 1 }]), oldRecord("2020-01-02T00:00:00.000Z", null, [null])]
    .map((record, n) => writeRecord(state, `broken-${n}.json`, record));
  const folder = join(recordsIn(state), "folder.json");
  mkdirSync(folder);

  const { url, exited, stderr } = await start(state);
  expect(dataIn(await (await fetch(url)).text()).history).toMatchObject([{ questions: [{ question: "good" }] }]);
  for (const index of [0, 1]) expect((await post(url, { index, option: "right" })).status).toBe(204);
  expect(await exited).toBe(0);
  for (const path of [...broken, folder]) expect(stderr()).toContain(path);
  expect(stderr()).not.toContain("good.json");
});

test("a records folder that cannot be listed leaves the history empty, is named on stderr, and the quiz still runs", async () => {
  const state = stateDir();
  mkdirSync(recordsIn(state), { recursive: true });
  chmodSync(recordsIn(state), 0o300);
  try {
    const { url, exited, stderr } = await start(state);
    expect(dataIn(await (await fetch(url)).text()).history).toEqual([]);
    for (const index of [0, 1]) expect((await post(url, { index, option: "right" })).status).toBe(204);
    expect(await exited).toBe(0);
    expect(stderr()).toContain(`Cannot read ${recordsIn(state)}`);
  } finally {
    chmodSync(recordsIn(state), 0o700);
  }
});
