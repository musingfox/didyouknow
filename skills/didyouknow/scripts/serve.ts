import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Collection } from "./collect.ts";
import { type EarlierQuiz, parseQuiz, type Question, render } from "./render.ts";

/** valid is left out when the check could not settle whether the question is right. */
export interface Review {
  valid?: boolean;
  reason: string;
}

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
        text(q?.question) && text(q.answer) && (q.chosen === null || text(q.chosen)) && (q.correct === null || typeof q.correct === "boolean") && [q.disputed, q.valid, q.mine].every((value) => value === undefined || typeof value === "boolean") &&
        [q.reason, q.explanation, q.area, q.module].every((value) => value === undefined || text(value)) && (q.distractors === undefined || (Array.isArray(q.distractors) && q.distractors.every(text))));
      if (!valid) throw new Error("not a quiz record");
      const answered = questions.filter((q: { correct: boolean | null }) => q.correct !== null)
        .map((q: EarlierQuiz["questions"][number]) => ({ question: q.question, answer: q.answer, chosen: q.chosen, correct: q.correct, disputed: q.disputed, valid: q.valid, reason: q.reason, explanation: q.explanation, distractors: q.distractors, area: q.area, module: q.module, mine: q.mine }));
      return answered.length === 0 ? [] : [{ startedAt, total: questions.length, questions: answered }];
    } catch (error) {
      leaveOut(path, error);
      return [];
    }
  });
  return quizzes.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

/**
 * Serves the quiz on loopback, records each answer under stateDir, and returns the page's URL. review checks a question
 * whose answer the person disputes; without it, the dispute is only recorded.
 */
export async function serve(collection: Collection, input: unknown, stateDir: string, { idleMs = 3_600_000, review }: { idleMs?: number; review?: (question: Question) => Promise<Review> } = {}) {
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
      /** The person disputes the answer. It counts as before, until a review finds the question wrong. */
      disputed: undefined as true | undefined,
      /** What the review found, if it could tell. false: the question is wrong and does not count. */
      valid: undefined as boolean | undefined,
      /** What the review said about it, also when it could not tell. */
      reason: undefined as string | undefined,
      explanation: q.explanation,
      distractors: q.distractors,
      area: q.area,
      module: q.module,
      /** Every commit it cites is the person's own. */
      mine: q.mine,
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
    throw new Error(`Cannot write records to ${directory}: ${(error as Error).message}`, { cause: error });
  }
  const html = await render(collection, input, earlierQuizzes(directory), review !== undefined);

  function save() {
    writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`);
    renameSync(temporary, path);
  }

  /** Open pages. While there is one, the person can still dispute an answer after the last question. */
  const pages = new Set<ServerResponse>();
  /** By question; undefined while the review runs. */
  const reviews = new Map<number, Review | undefined>();
  function endWhenDone() {
    if (record.finishedAt === null || pages.size > 0 || [...reviews.values()].includes(undefined)) return;
    clearTimeout(idle);
    // Graceful: a response under way is still sent.
    server.close();
  }

  function saved(): [status: number, text?: string] {
    try {
      save();
    } catch (error) {
      console.error(`Cannot save ${path}: ${(error as Error).message}`);
      return [500, "Not saved"];
    }
    endWhenDone();
    return [204];
  }

  async function check(index: number) {
    if (!review) return;
    const tell = (found: Review | { error: string }) => {
      for (const page of pages) page.write(`${JSON.stringify({ index, ...found })}\n`);
    };
    if (reviews.has(index)) {
      const found = reviews.get(index);
      if (found) tell(found);
      return;
    }
    reviews.set(index, undefined);
    try {
      const found = await review(questions[index]!);
      reviews.set(index, found);
      Object.assign(record.questions[index]!, found);
      save();
      tell(found);
    } catch (error) {
      // Disputing it again starts over.
      reviews.delete(index);
      const { message } = error as Error;
      console.error(`Question ${index + 1} could not be checked: ${message}`);
      tell({ error: message });
    }
    endWhenDone();
  }

  /** undefined when the response has been taken care of. */
  async function answer(request: IncomingMessage, response: ServerResponse): Promise<[status: number, text?: string] | undefined> {
    const body = await readBody(request);
    if (body?.watch === true) {
      // Never ended: it carries what the reviews find, and breaks when the page closes, however that happens.
      pages.add(response);
      response.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", connection: "close" }).flushHeaders();
      await new Promise((resolve) => response.on("close", resolve));
      pages.delete(response);
      endWhenDone();
      return undefined;
    }
    if (body === undefined) return [413, "Too large"];
    const index: unknown = body?.index;
    const option: unknown = body?.option;
    const q = typeof index === "number" ? questions[index] : undefined;
    if (q && typeof body.disputed === "boolean") {
      const entry = record.questions[index as number]!;
      if (entry.correct === null) return [400, "Not answered yet"];
      entry.disputed = body.disputed || undefined;
      const result = saved();
      if (body.disputed && result[0] === 204) void check(index as number);
      return result;
    }
    // null is 我不知道.
    if (!q || (option !== null && (typeof option !== "string" || ![q.answer, ...q.distractors].includes(option)))) return [400, "Invalid answer"];
    const entry = record.questions[index as number]!;
    // A reloaded page asks again after it has shown the answers, so the first choice stands.
    if (entry.correct !== null && entry.chosen !== option) return [409, "Already answered"];
    entry.chosen = option;
    entry.correct = option === q.answer;
    if (record.questions.every((e) => e.correct !== null)) record.finishedAt ??= new Date().toISOString();
    return saved();
  }

  const secret = `/${crypto.randomUUID()}`;
  let idle: ReturnType<typeof setTimeout>;
  function postpone() {
    clearTimeout(idle);
    idle = setTimeout(() => {
      server.close();
      server.closeAllConnections();
    }, idleMs);
  }

  async function reply(request: IncomingMessage, response: ServerResponse): Promise<[status: number, text?: string, type?: string] | undefined> {
    const { host, origin } = request.headers;
    const own = `127.0.0.1:${(server.address() as AddressInfo | null)?.port}`;
    const foreign = origin === undefined ? request.method !== "GET" : origin !== `http://${own}`;
    if (host !== own || foreign) return [403, "Forbidden"];
    if (request.url?.split("?")[0] !== secret) return [404, "Not found"];
    if (request.method === "GET") return [200, html, "text/html; charset=utf-8"];
    if (request.method === "POST") return answer(request, response);
    return [405, "Method not allowed"];
  }

  const server = createServer(async (request, response) => {
    postpone();
    const answered = await reply(request, response);
    if (!answered) return;
    const [status, text, type = "text/plain; charset=utf-8"] = answered;
    // A connection kept open would keep the finished server running.
    response.writeHead(status, { "content-type": type, "cache-control": "no-store", connection: "close" }).end(text);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", (error) => reject(new Error(`Cannot listen on 127.0.0.1: ${error.message}`)));
    server.listen(0, "127.0.0.1", resolve);
  });
  postpone();
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}${secret}`;
}

/** undefined when it is too large, null when it is not JSON. */
async function readBody(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 64 * 1024) return undefined;
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
}
