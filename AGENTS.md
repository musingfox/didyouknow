# Working on didyouknow

didyouknow quizzes a person on what agents changed in a repository. It ships in two forms from the same scripts:

- **the skill**, `skills/didyouknow/`, installed as a plugin: the person's own agent writes the quiz by following
  `scripts/guide.md`
- **`dyk`**, `cli/dyk.ts`, on npm as `dyk-quiz`: it runs an agent non-interactively, then serves the quiz

Both go through `collect.ts` (commits), `render.ts` (checks the quiz, fills `template.html`) and `serve.ts` (local
server, records the answers).

## Commands

```sh
bun install
bun test
TEST_RUNTIME=bun bun test test/dyk.test.ts   # dyk on Bun; the default is Node.js
bun run coverage                             # branch coverage, and fails under the limit in .c8rc.json
bun run lint
bun run typecheck
node cli/dyk.ts --help                       # run from source
```

The tests use stand-in agents and never call a model. `test/page.test.ts` opens the page in headless Chrome or
Chromium; if Bun does not find yours, set `BUN_CHROME_PATH`. `main` takes only pull requests on which everything in
`.github/workflows/test.yml` passes. Coverage counts only what runs on Node.js in a process of its own, so a test that
imports a module into Bun adds nothing to it. After changing the page, look at it in a browser: light and dark, wide
and phone width.

## Constraints

- **Node.js 22.18+ and Bun both run everything.** Use `node:` modules, not `Bun.*`, outside `test/`. The skill runs
  as `.ts` without a build, so only erasable TypeScript syntax works, and imports keep their `.ts` ending.
- **npm gets a bundle.** Node.js refuses TypeScript inside `node_modules`, so `prepack` builds `dist/`. A new file
  that is read at run time must be copied there by the `build` script.
- **No runtime dependencies.** The skill is copied as a folder, with nothing installed.
- **The page is one self-contained file.** `template.html` loads nothing from the network.
- **Commits, diffs and the quiz are untrusted.** Show their text as plain text, never as HTML. `dyk` starts each
  agent with as little access as its flags allow; when you change those flags, update `docs/reference.md`.
- **The server is for this computer only.** Keep it on 127.0.0.1, behind the secret path.

## Decisions to keep

These were chosen by the owner. Ask before changing them.

- 我不知道 is offered on every question, and is shown apart from a wrong answer everywhere: one is not knowing, the
  other is a mistaken belief.
- The colours come from the warm theme: 知道 orange, 不知道 warm grey, 答錯 dark red. No coloured edge strips.
- `--agent` and `--model` are separate. Never infer one from the other. When a model fails, show the agent's own
  message and add no workaround.
- A repository's shared prompt is used only after the person approved that exact text.

## Changes and releases

- `README.md` and `README.zh-tw.md` say the same thing. Change both together.
- Commit subjects start with `feat:`, `fix:`, `docs:`, `ci:` or `chore:`, and the body says why.
- The version is in both `package.json` and `.claude-plugin/plugin.json`; a test keeps them equal.
- To release: merge the version change, run `npm publish` from that commit, then create the GitHub release
  `v<version>`. Publishing needs the owner to confirm in a browser.
