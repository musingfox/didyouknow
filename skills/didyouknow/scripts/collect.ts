import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { lastFinishedQuiz } from "./serve.ts";

export interface Commit {
  sha: string;
  date: string;
  /** The person running this wrote it. Left out when git does not know who that is. */
  mine?: boolean;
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
export function parseSince(value: string, now = new Date()): Date | { revision: string } {
  // At most 4 digits, because a short commit hash can be all digits up to a final d.
  const duration = /^(\d{1,4})([hdw])$/.exec(value);
  if (duration) return new Date(now.getTime() - Number(duration[1]) * HOURS[duration[2] as keyof typeof HOURS] * 3_600_000);
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (day) {
    const date = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
    if (date.getMonth() === Number(day[2]) - 1 && date.getDate() === Number(day[3])) return date;
  }
  return { revision: value };
}

/** null in a shallow clone. Histories with several roots need one that every clone agrees on. */
export function rootCommit(git: (...args: string[]) => string, head: string) {
  if (git("rev-parse", "--is-shallow-repository").trim() === "true") return null;
  return git("rev-list", "--max-parents=0", head).trim().split("\n").sort()[0]!;
}

/** A date, a tag or commit, or the directory of quiz records to continue from. */
export function collect(repoPath: string, from: Date | { revision: string } | { stateDir: string }): Collection {
  const until = new Date();
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repoPath, ...args], { encoding: "utf8", maxBuffer: 1024 ** 3, stdio: ["ignore", "pipe", "pipe"] });
  const head = git("rev-parse", "--verify", "HEAD").trim();
  const root = rootCommit(git, head);
  const exists = (sha: string) => {
    try {
      git("cat-file", "-e", `${sha}^{commit}`);
      return true;
    } catch {
      return false;
    }
  };
  // Plain --since stops at the first older commit, which drops commits after a rebase or clock skew.
  const dated = (date: Date) => [`--since-as-filter=${date.toISOString()}`, head];
  // --cherry-pick leaves out what a rebase, an amend or a backport only copied.
  const after = (sha: string) => ["--cherry-pick", "--right-only", `${sha}...${head}`];
  const repo = resolve(repoPath);

  let since: Date;
  let revisions: string[];
  let empty: string;
  let note: string | undefined;
  if (from instanceof Date) {
    since = from;
    revisions = dated(since);
    empty = `No commits in ${repo} since ${since.toISOString()}`;
  } else if ("revision" in from) {
    let start: string;
    try {
      start = git("rev-parse", "--verify", "--end-of-options", `${from.revision}^{commit}`).trim();
    } catch (error) {
      throw new Error(`--since takes 12h, 7d, 2w, a date such as 2026-01-31, or a tag or commit in ${repo}, got "${from.revision}"`, { cause: error });
    }
    since = new Date(git("log", "-1", "--no-show-signature", "--format=%cI", start).trim());
    revisions = after(start);
    empty = `No commits in ${repo} since ${from.revision}`;
  } else {
    const last = root === null ? undefined : lastFinishedQuiz(from.stateDir, root);
    if (last) {
      const day = new Date(last.startedAt).toLocaleDateString("sv-SE");
      since = new Date(last.until);
      revisions = exists(last.head) ? after(last.head) : dated(since);
      empty = `No new commits in ${repo} since the quiz of ${day}. Use --since to choose a period.`;
      note = `Covering what is new since the quiz of ${day}.`;
    } else {
      since = new Date(until.getTime() - 7 * HOURS.d * 3_600_000);
      revisions = dated(since);
      empty = `No finished quiz to start from, and no commits in ${repo} in the last 7 days. Use --since to choose a period.`;
      note = "No finished quiz to start from: covering the last 7 days.";
    }
  }

  const me = identity(git);
  const output = git(
    "-c", "core.quotePath=false",
    "log", "--no-merges", "--no-renames", "--no-show-signature", "--no-color", "--numstat",
    "--format=%x1e%H%x1f%cI%x1f%aN%x1f%aE%x1f%s%x1f%b%x1f",
    ...revisions,
  );
  const commits = output.split("\x1e").slice(1).map((record) => parseCommit(record, me));
  if (commits.length === 0) throw new Error(empty);
  // console.error would show it in red on a terminal under Bun, like an error.
  if (note) process.stderr.write(`${note}\n`);
  return { repo, root, head, since: since.toISOString(), until: until.toISOString(), commits };
}

/** Who commits here, as .mailmap names them. */
function identity(git: (...args: string[]) => string) {
  try {
    const contact = git("check-mailmap", `${git("config", "user.name").trim()} <${git("config", "user.email").trim()}>`);
    const [, name, email] = /^(.*) <(.*)>$/.exec(contact.trim())!;
    return { name, email: email!.toLowerCase() };
  } catch {
    return undefined;
  }
}

function parseCommit(record: string, me: ReturnType<typeof identity>): Commit {
  const [sha = "", date = "", name, email = "", subject = "", body = "", stats = ""] = record.split("\x1f");
  const files = stats.split("\n").filter(Boolean).map((line) => {
    const [added, deleted, ...path] = line.split("\t");
    const count = (n?: string) => (n === "-" ? null : Number(n));
    return { path: path.join("\t"), added: count(added), deleted: count(deleted) };
  });
  // By name too, because what is merged on GitHub can carry another address of the same person.
  const mine = me && (email.toLowerCase() === me.email || name === me.name);
  return { sha, date, mine, subject, body: body.trim(), files };
}
