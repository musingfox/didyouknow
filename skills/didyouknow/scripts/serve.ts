import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Collection } from "./collect.ts";
import { type EarlierQuiz, parseQuiz, render } from "./render.ts";

export function lastFinishedQuiz(stateDir: string, root: string) {
  const directory = join(stateDir, root);
  const unreadable = (path: string, error: unknown) => new Error(`Cannot read ${path}: ${(error as Error).message}. Use --since to choose a period.`);
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw unreadable(directory, error);
  }
  let last: { startedAt: string; head: string; until: string } | undefined;
  for (const name of names.filter((n) => n.endsWith(".json"))) {
    const path = join(directory, name);
    try {
      const { startedAt, finishedAt, head, until } = JSON.parse(readFileSync(path, "utf8"));
      // head becomes a git argument.
      const valid = typeof startedAt === "string" && (finishedAt === null || typeof finishedAt === "string") && /^[0-9a-f]{40,64}$/.test(head) && !Number.isNaN(Date.parse(until));
      if (!valid) throw new Error("not a quiz record");
      if (finishedAt !== null && (!last || startedAt > last.startedAt)) last = { startedAt, head, until };
    } catch (error) {
      throw unreadable(path, error);
    }
  }
  return last;
}

/** Newest first. What cannot be read is reported and left out. */
function earlierQuizzes(directory: string): EarlierQuiz[] {
  const leaveOut = (path: string, error: unknown) => console.error(`Cannot read ${path}: ${(error as Error).message}. The quiz goes on without it in the history.`);
  let names: string[] = [];
  try {
    names = readdirSync(directory);
  } catch (error) {
    leaveOut(directory, error);
  }
  const text = (value: unknown) => typeof value === "string";
  const quizzes = names.filter((n) => n.endsWith(".json")).flatMap((name) => {
    const path = join(directory, name);
    try {
      const { startedAt, questions } = JSON.parse(readFileSync(path, "utf8"));
      const valid = text(startedAt) && !Number.isNaN(Date.parse(startedAt)) && Array.isArray(questions) && questions.every((q) =>
        text(q?.question) && text(q.answer) && (q.chosen === null || text(q.chosen)) && (q.correct === null || typeof q.correct === "boolean") &&
        (q.explanation === undefined || text(q.explanation)) && (q.distractors === undefined || (Array.isArray(q.distractors) && q.distractors.every(text))));
      if (!valid) throw new Error("not a quiz record");
      const answered = questions.filter((q: { correct: boolean | null }) => q.correct !== null)
        .map(({ question, answer, chosen, correct, explanation, distractors }: EarlierQuiz["questions"][number]) => ({ question, answer, chosen, correct, explanation, distractors }));
      return answered.length === 0 ? [] : [{ startedAt, total: questions.length, questions: answered }];
    } catch (error) {
      leaveOut(path, error);
      return [];
    }
  });
  return quizzes.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

/** Serves the quiz on loopback, records each answer under stateDir, and returns the page's URL. */
export async function serve(collection: Collection, input: unknown, stateDir: string, idleMs = 3_600_000) {
  const { questions } = parseQuiz(input, collection);
  const { root, head } = collection;
  if (root === null) throw new Error("Cannot record a quiz on a shallow clone: without the root commit the record has no place to go. Use render instead.");
  // root becomes a directory name, and commits.json is a file anyone can write.
  if (!/^[0-9a-f]{40,64}$/.test(root)) throw new Error("commits.json has no root commit; run collect again");

  const startedAt = new Date().toISOString();
  const record = {
    version: 1,
    startedAt,
    finishedAt: null as string | null,
    repo: collection.repo,
    root,
    head,
    since: collection.since,
    until: collection.until,
    questions: questions.map((q) => ({
      question: q.question,
      answer: q.answer,
      chosen: null as string | null,
      correct: null as boolean | null,
      explanation: q.explanation,
      distractors: q.distractors,
      commits: q.commits.map((c) => c.sha),
    })),
  };

  const directory = join(stateDir, root);
  const path = join(directory, `${startedAt.replaceAll(":", "-")}-${crypto.randomUUID().slice(0, 8)}.json`);
  const temporary = `${path}.tmp`;
  try {
    mkdirSync(directory, { recursive: true });
    writeFileSync(temporary, "");
    rmSync(temporary);
  } catch (error) {
    throw new Error(`Cannot write records to ${directory}: ${(error as Error).message}`);
  }
  const html = await render(collection, input, earlierQuizzes(directory));

  function save() {
    writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`);
    renameSync(temporary, path);
  }

  async function answer(request: Request) {
    const body = await request.json().catch(() => null);
    const index: unknown = body?.index;
    const option: unknown = body?.option;
    const q = typeof index === "number" ? questions[index] : undefined;
    // null is 我不知道.
    if (!q || (option !== null && (typeof option !== "string" || ![q.answer, ...q.distractors].includes(option)))) return new Response("Invalid answer", { status: 400 });
    const entry = record.questions[index as number]!;
    // A reloaded page asks again after it has shown the answers, so the first choice stands.
    if (entry.correct !== null && entry.chosen !== option) return new Response("Already answered", { status: 409 });
    entry.chosen = option as string | null;
    entry.correct = option === q.answer;
    if (record.questions.every((e) => e.correct !== null)) record.finishedAt ??= new Date().toISOString();
    try {
      save();
    } catch (error) {
      console.error(`Cannot save ${path}: ${(error as Error).message}`);
      return new Response("Not saved", { status: 500 });
    }
    if (record.finishedAt !== null) {
      clearTimeout(idle);
      // Graceful: this response is still sent.
      void server.stop();
    }
    return new Response(null, { status: 204 });
  }

  const secret = `/${crypto.randomUUID()}`;
  let idle: ReturnType<typeof setTimeout>;
  function postpone() {
    clearTimeout(idle);
    idle = setTimeout(() => void server.stop(true), idleMs);
  }

  function listen() {
    try {
      return Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        maxRequestBodySize: 64 * 1024,
        fetch(request, server) {
          postpone();
          const host = `127.0.0.1:${server.port}`;
          const origin = request.headers.get("origin");
          const foreign = origin === null ? request.method !== "GET" : origin !== `http://${host}`;
          if (request.headers.get("host") !== host || foreign) return new Response("Forbidden", { status: 403 });
          if (new URL(request.url).pathname !== secret) return new Response("Not found", { status: 404 });
          if (request.method === "GET") return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
          if (request.method === "POST") return answer(request);
          return new Response("Method not allowed", { status: 405 });
        },
      });
    } catch (error) {
      throw new Error(`Cannot listen on 127.0.0.1: ${(error as Error).message}`);
    }
  }
  const server = listen();
  postpone();
  return `http://127.0.0.1:${server.port}${secret}`;
}
