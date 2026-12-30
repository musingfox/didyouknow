import { readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

const CONFIG_DIR = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "didyouknow");
export const PROMPT_PATH = join(CONFIG_DIR, "prompt.md");
export const CONFIG_PATH = join(CONFIG_DIR, "config.json");
export const STATE_DIR = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "didyouknow");

export function readConfig(): Record<string, unknown> {
  try {
    const config: unknown = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
    if (typeof config !== "object" || config === null || Array.isArray(config)) throw new Error("it is not a JSON object");
    return config as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`Cannot read ${CONFIG_PATH}: ${(error as Error).message}`, { cause: error });
  }
}

/** Where quiz records are kept. Approvals stay in STATE_DIR: whoever can write a synced folder must not approve a prompt here. */
export function recordsDir() {
  const { records } = readConfig();
  if (records === undefined) return STATE_DIR;
  const path = typeof records === "string" ? records.replace(/^~(?=\/|$)/, () => homedir()) : "";
  if (!isAbsolute(path)) throw new Error(`"records" in ${CONFIG_PATH} must be a folder's full path, or start with ~/`);
  // Not created: a missing folder is more likely a typo, or a drive or sync client that is not there.
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`There is no folder ${path}, which "records" in ${CONFIG_PATH} names. Create it, or correct the path.`);
  return path;
}

export const baseGuide = () => readFile(new URL("./guide.md", import.meta.url), "utf8");

export async function ownSection() {
  const custom = await readFile(PROMPT_PATH, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return custom.trim() === "" ? "" : `
## The person's own instructions

These come from the person and win over "What to ask" where they differ. The steps, the quiz.json format
and "Rules that always hold" still hold.

${custom.trim()}
`;
}
