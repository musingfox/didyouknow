import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const cli = join(import.meta.dir, "../skills/didyouknow/scripts/cli.ts");
setDefaultTimeout(60_000);
let work: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "didyouknow-shared-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function fixture(text?: string) {
  const repo = mkdtempSync(join(work, "repo it's "));
  const state = mkdtempSync(join(work, "state-"));
  const config = mkdtempSync(join(work, "config-"));
  git(repo, "init", "-q");
  git(repo, "commit", "-q", "--allow-empty", "-m", "first");
  const share = (content: string, at = repo) => {
    mkdirSync(join(at, ".didyouknow"), { recursive: true });
    writeFileSync(join(at, ".didyouknow", "prompt.md"), content);
  };
  if (text !== undefined) share(text);
  const run = (args: string[], cwd = repo) =>
    spawnSync(cli, args, { encoding: "utf8", cwd, env: { ...process.env, XDG_STATE_HOME: state, XDG_CONFIG_HOME: config } });
  const guide = (...args: string[]) => {
    const result = run(["guide", ...args]);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    return result.stdout;
  };
  return { repo, state, config, share, run, guide };
}

const TEXT = "Ask mostly about the data format.\n";
const plain = () => fixture().guide();

test("a missing or blank shared prompt changes nothing, in or outside a repository", () => {
  const base = plain();
  expect(fixture(" \n").guide()).toBe(base);
  const outside = mkdtempSync(join(work, "plain-"));
  mkdirSync(join(outside, ".didyouknow"));
  writeFileSync(join(outside, ".didyouknow", "prompt.md"), TEXT);
  expect(fixture().guide(outside)).toBe(base);
});

test("an unapproved prompt is announced with path and hash, and its text is not printed", () => {
  const { repo, guide } = fixture(TEXT);
  const output = guide();
  expect(output).toStartWith(plain());
  expect(output).not.toContain("data format.");
  expect(output).toContain(join(".didyouknow", "prompt.md"));
  expect(output).toContain(sha256(TEXT));
  expect(output).toContain("must not follow");
  mkdirSync(join(repo, "sub"));
  expect(guide(join(repo, "sub"))).toContain(sha256(TEXT));
});

test("the printed commands work as written, and the approved text comes after the person's own", () => {
  const { repo, config, run, guide } = fixture(TEXT);
  mkdirSync(join(config, "didyouknow"));
  writeFileSync(join(config, "didyouknow", "prompt.md"), "Own wish.\n");
  const command = /`didyouknow (approve [^`]+)`/.exec(guide(repo))![1]!;
  const shell = spawnSync("sh", ["-c", `"$0" ${command}`, cli], { encoding: "utf8", env: { ...process.env, XDG_STATE_HOME: join(config, "..", "quoted-state") } });
  expect(shell.stderr).toBe("");
  expect(shell.status).toBe(0);

  expect(run(["approve", repo, sha256(TEXT)]).status).toBe(0);
  const output = guide();
  expect(output).toEndWith(`\n${TEXT}`);
  expect(output.indexOf("Own wish.")).toBeGreaterThan(0);
  expect(output.indexOf("Own wish.")).toBeLessThan(output.indexOf("data format."));
});

test("approve refuses a hash the file no longer has, and a changed file needs approval again", () => {
  const { repo, share, run, guide } = fixture(TEXT);
  share("Changed.\n");
  const stale = run(["approve", repo, sha256(TEXT)]);
  expect(stale.status).toBe(1);
  expect(stale.stderr).toContain("does not have that hash");
  expect(guide()).not.toContain("Changed.");

  expect(run(["approve", repo, sha256("Changed.\n")]).status).toBe(0);
  expect(guide()).toContain("Changed.");
  share("Changed.\n\n");
  expect(guide()).not.toContain("Changed.");
});

test("an approval covers clones of the repository, not another repository", () => {
  const { repo, share, run, guide } = fixture(TEXT);
  expect(run(["approve", repo, sha256(TEXT)]).status).toBe(0);
  const clone = join(mkdtempSync(join(work, "clone-")), "clone");
  git(work, "clone", "-q", repo, clone);
  share(TEXT, clone);
  expect(guide(clone)).toContain("data format.");

  const other = mkdtempSync(join(work, "other-"));
  git(other, "init", "-q");
  git(other, "commit", "-q", "--allow-empty", "-m", "another root");
  share(TEXT, other);
  expect(guide(other)).not.toContain("data format.");
});

test("an approval is not taken for a quiz record", () => {
  const { repo, run } = fixture(TEXT);
  expect(run(["approve", repo, sha256(TEXT)]).status).toBe(0);
  const collected = run(["collect", repo]);
  expect(collected.stderr).toBe("No finished quiz to start from: covering the last 7 days.\n");
  expect(collected.status).toBe(0);
});

test("a text with invisible characters is left out and cannot be approved", () => {
  for (const code of [0xe0041, 0x202e, 0x200b, 0xe0100, 0x1b, 0x0d]) {
    const text = `Ask about${String.fromCodePoint(code)} data.\n`;
    const { repo, run, guide } = fixture(text);
    expect(guide()).toContain(`invisible character, U+${code.toString(16).toUpperCase().padStart(4, "0")}`);
    expect(run(["approve", repo, sha256(text)]).status).toBe(1);
  }
  expect(fixture("多考資料格式。\r\n\t- 錯誤處理 🙂\r\n").guide()).toContain("waits for the person's approval");
});

test("a link, or a repository without a root commit to tie to, is left out", () => {
  const secret = join(work, "secret");
  writeFileSync(secret, "top secret\n");
  for (const link of ["file", "directory"]) {
    const { repo, run, guide } = fixture();
    if (link === "file") {
      mkdirSync(join(repo, ".didyouknow"));
      symlinkSync(secret, join(repo, ".didyouknow", "prompt.md"));
    } else {
      const elsewhere = mkdtempSync(join(work, "elsewhere-"));
      writeFileSync(join(elsewhere, "prompt.md"), "top secret\n");
      symlinkSync(elsewhere, join(repo, ".didyouknow"));
    }
    expect(guide()).toContain("not a regular file");
    expect(guide()).not.toContain(sha256("top secret\n"));
    expect(run(["approve", repo, sha256("top secret\n")]).status).toBe(1);
  }

  const { repo, share, guide } = fixture(TEXT);
  git(repo, "commit", "-q", "--allow-empty", "-m", "second");
  const shallow = join(mkdtempSync(join(work, "shallow-")), "clone");
  git(work, "clone", "-q", "--depth", "1", `file://${repo}`, shallow);
  share(TEXT, shallow);
  expect(guide(shallow)).toContain("shallow clone");
  expect(guide(shallow)).not.toContain("data format.");
});

test("a .didyouknow without a prompt in it, folder or file, changes nothing", () => {
  const base = plain();
  const folder = fixture();
  mkdirSync(join(folder.repo, ".didyouknow"));
  expect(folder.guide()).toBe(base);
  const single = fixture();
  writeFileSync(join(single.repo, ".didyouknow"), TEXT);
  expect(single.guide()).toBe(base);
});

test("approve says so when there is no shared prompt, and approves nothing", () => {
  const { repo, state, run } = fixture();
  const result = run(["approve", repo, sha256(TEXT)]);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("no shared prompt");
  expect(readdirSync(state)).toEqual([]);
});

test("a repository without a commit has nothing to tie an approval to", () => {
  const { share, run, guide } = fixture();
  const unborn = mkdtempSync(join(work, "unborn-"));
  git(unborn, "init", "-q");
  share(TEXT, unborn);
  expect(guide(unborn)).toContain("no commit to tie an approval to");
  expect(guide(unborn)).not.toContain("data format.");
  const result = run(["approve", unborn, sha256(TEXT)]);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("no commit to tie an approval to");
});

test("a git that fails for any other reason is an error, not a repository without a prompt", () => {
  const { run } = fixture(TEXT);
  const missing = join(work, "no-such-repository");
  const result = run(["guide", missing]);
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain(missing);

  const node = execFileSync("node", ["-p", "process.execPath"], { encoding: "utf8" }).trim();
  const withoutGit = spawnSync(node, [cli, "guide"], { encoding: "utf8", env: { ...process.env, PATH: mkdtempSync(join(work, "empty-path-")) } });
  expect(withoutGit.status).toBe(1);
  expect(withoutGit.stdout).toBe("");
  expect(withoutGit.stderr).toContain("ENOENT");
});
