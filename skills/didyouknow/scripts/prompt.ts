import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const PROMPT_PATH = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "didyouknow", "prompt.md");
export const STATE_DIR = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "didyouknow");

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
