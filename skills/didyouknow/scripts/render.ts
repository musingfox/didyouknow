import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import type { Collection } from "./collect.ts";

/** Fixed, so that the results of several quizzes can be added up. guide.md explains each. */
export const AREAS = ["前端", "後端", "基礎設施", "資料", "文件", "其他"];

export interface EarlierQuiz {
  startedAt: string;
  total: number;
  /** only the answered ones: the next quiz may ask the others again */
  questions: { question: string; answer: string; chosen: string | null; correct: boolean; disputed?: boolean; valid?: boolean; reason?: string; explanation?: string; distractors?: string[]; area?: string; module?: string; mine?: boolean }[];
}

/**
 * With earlier quizzes, even none, the page is one that serve records; without, it is a file people share. reviews says
 * whether a disputed question is checked.
 */
export async function render(collection: Collection, input: unknown, history?: EarlierQuiz[], reviews = false): Promise<string> {
  const { summary, questions } = parseQuiz(input, collection);
  const short = <T extends { commits: { sha: string; subject: string }[] }>(item: T) =>
    ({ ...item, commits: item.commits.map((c) => ({ ...c, sha: c.sha.slice(0, 10) })) });
  const data = {
    repo: basename(collection.repo),
    since: collection.since,
    until: collection.until,
    commitCount: collection.commits.length,
    record: history !== undefined,
    reviews,
    history,
    summary: summary.map(short),
    // Whoever is sent the file is someone else.
    questions: questions.map((q) => short({ ...q, mine: history && q.mine })),
  };
  const template = await readFile(new URL("./template.html", import.meta.url), "utf8");
  const json = JSON.stringify(data).replaceAll("<", "\\x3c");
  return template.replace("__QUIZ_DATA__", () => json);
}

export type Question = ReturnType<typeof parseQuiz>["questions"][number];

export function parseQuiz(input: unknown, collection: Collection) {
  const root = object(input, "quiz");
  return {
    summary: list(root.summary, "summary").map((value, i) => {
      const at = `summary[${i}]`;
      const item = object(value, at);
      return {
        title: text(item.title, `${at}.title`),
        detail: text(item.detail, `${at}.detail`),
        commits: citations(item.commits, `${at}.commits`, collection),
      };
    }),
    // The person's own first, as the page shows them in two groups.
    questions: list(root.questions, "questions").map((value, i) => {
      const at = `questions[${i}]`;
      const item = object(value, at);
      const answer = text(item.answer, `${at}.answer`);
      const distractors = list(item.distractors, `${at}.distractors`).map((d, j) => text(d, `${at}.distractors[${j}]`));
      if (new Set([answer, ...distractors]).size !== distractors.length + 1) throw new Error(`${at} has duplicate options`);
      const longest = Math.max(...distractors.map((d) => d.length));
      if (answer.length > longest * 1.25 + 5) throw new Error(`${at}.answer has ${answer.length} characters but the longest distractor has ${longest}, which gives the answer away; shorten the answer and move detail to the explanation`);
      const cited = citations(item.commits, `${at}.commits`, collection);
      const mine = cited.map(({ sha }) => collection.commits.find((c) => c.sha === sha)!.mine);
      const area = text(item.area, `${at}.area`);
      if (!AREAS.includes(area)) throw new Error(`${at}.area must be one of ${AREAS.join(", ")}`);
      return {
        question: text(item.question, `${at}.question`),
        answer,
        distractors,
        explanation: text(item.explanation, `${at}.explanation`),
        area,
        module: text(item.module, `${at}.module`),
        commits: cited,
        mine: mine.includes(undefined) ? undefined : !mine.includes(false),
      };
    }).sort((a, b) => Number(a.mine === false) - Number(b.mine === false)),
  };
}

function citations(value: unknown, at: string, collection: Collection) {
  return list(value, at).map((entry, i) => {
    const sha = text(entry, `${at}[${i}]`);
    const matches = sha.length < 7 ? [] : collection.commits.filter((c) => c.sha.startsWith(sha));
    if (matches.length !== 1) throw new Error(`${at}[${i}]: "${sha}" does not identify one collected commit (use at least 7 characters)`);
    return { sha: matches[0]!.sha, subject: matches[0]!.subject };
  });
}

function object(value: unknown, at: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${at} must be an object`);
  return value as Record<string, unknown>;
}

function list(value: unknown, at: string): unknown[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${at} must be a non-empty array`);
  return value;
}

function text(value: unknown, at: string): string {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${at} must be a non-empty string`);
  return value;
}
