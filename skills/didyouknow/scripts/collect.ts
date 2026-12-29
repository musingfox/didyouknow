import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

export interface Commit {
  sha: string;
  date: string;
  subject: string;
  body: string;
  /** added and deleted are null for binary files */
  files: { path: string; added: number | null; deleted: number | null }[];
}

export interface Collection {
  repo: string;
  /** null in a shallow clone, where the root commit is not there to be found */
  root: string | null;
  head: string;
  since: string;
  until: string;
  commits: Commit[];
}

const HOURS = { h: 1, d: 24, w: 168 };

// git itself never rejects a date it cannot parse; it silently picks another one.
export function parseSince(value: string, now = new Date()): Date {
  const duration = /^(\d+)([hdw])$/.exec(value);
  if (duration) {
    const date = new Date(now.getTime() - Number(duration[1]) * HOURS[duration[2] as keyof typeof HOURS] * 3_600_000);
    if (!Number.isNaN(date.getTime())) return date;
  }
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (day) {
    const date = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
    if (date.getMonth() === Number(day[2]) - 1 && date.getDate() === Number(day[3])) return date;
  }
  throw new Error(`--since must look like 12h, 7d, 2w or 2026-01-31, got "${value}"`);
}

export function collect(repoPath: string, since: Date): Collection {
  const until = new Date();
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repoPath, ...args], { encoding: "utf8", maxBuffer: 1024 ** 3, stdio: ["ignore", "pipe", "pipe"] });
  const head = git("rev-parse", "--verify", "HEAD").trim();
  const shallow = git("rev-parse", "--is-shallow-repository").trim() === "true";
  // Histories with several roots need one that every clone agrees on.
  const root = shallow ? null : git("rev-list", "--max-parents=0", head).trim().split("\n").sort()[0]!;
  const output = git(
    "-c", "core.quotePath=false",
    "log", "--no-merges", "--no-renames", "--no-show-signature", "--no-color", "--numstat",
    // Plain --since stops at the first older commit, which drops commits after a rebase or clock skew.
    `--since-as-filter=${since.toISOString()}`,
    "--format=%x1e%H%x1f%cI%x1f%s%x1f%b%x1f",
    head,
  );
  const commits = output.split("\x1e").slice(1).map(parseCommit);
  if (commits.length === 0) throw new Error(`No commits in ${resolve(repoPath)} since ${since.toISOString()}`);
  return { repo: resolve(repoPath), root, head, since: since.toISOString(), until: until.toISOString(), commits };
}

function parseCommit(record: string): Commit {
  const [sha = "", date = "", subject = "", body = "", stats = ""] = record.split("\x1f");
  const files = stats.split("\n").filter(Boolean).map((line) => {
    const [added, deleted, ...path] = line.split("\t");
    const count = (n?: string) => (n === "-" ? null : Number(n));
    return { path: path.join("\t"), added: count(added), deleted: count(deleted) };
  });
  return { sha, date, subject, body: body.trim(), files };
}
