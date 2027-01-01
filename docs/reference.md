# Reference

## What each agent may do

A commit can hold text that tries to give the agent orders, so `dyk` runs the agent without the means to act on
them. Codex runs in a read-only sandbox, with your configuration. The others can write no file, run no command and
call no MCP server or extension, and the repository's own instruction files, settings, hooks and extensions are not
loaded. What is left differs:

- Codex, Grok Build, pi and omp can read files outside the repository. The others are refused that.
- Claude Code runs without your settings, hooks, plugins, MCP servers and CLAUDE.md, apart from your default model;
  settings your organization manages still apply.
- pi, omp and OpenCode run without your extensions, plugins, MCP servers and skills. OpenCode still reads your global
  `AGENTS.md`, and before 2.2.3 it still loads your plugins.
- Grok Build and Antigravity CLI have no way to turn off your own hooks, which run as in any session, or your own
  rules and MCP servers, which the agent may see but not call.
- Grok Build, Antigravity CLI and OpenCode keep the session in their history.

This is about `dyk`. Inside an agent session, the skill runs with whatever that session allows.

## Agent and model

With several agents installed, the first run in a terminal asks which one to use and saves it as `agent` in
`~/.config/didyouknow/config.json`; remove it there to be asked again. With only one installed, dyk uses that one.

`--model` is passed to the agent unchanged. Without it, the agent uses your default model.

## Records

Each quiz is one JSON file in `~/.local/state/didyouknow/<root commit>/`. The page draws your earlier scores from
them; open a column to see that quiz again.

To keep them elsewhere, such as in a folder that iCloud Drive or Dropbox syncs between your computers, create that
folder and name it in `~/.config/didyouknow/config.json` on each of them:

```json
{ "records": "~/Dropbox/didyouknow" }
```

- Earlier records do not move by themselves: move the folders named after a root commit there.
- Have the sync client keep the folder downloaded, because a record that is only online may fail to open.
- The records hold the questions and answers about your code, so whoever can read the folder can read those.

`$XDG_CONFIG_HOME` and `$XDG_STATE_HOME` replace `~/.config` and `~/.local/state` when set.

## Your changes and others'

When others have commits in the range too, the quiz asks about your changes first and then about theirs, and the results
count the two apart. A commit is yours when its author has the `user.email` or the `user.name` of your git configuration.
A question that cites anyone else's commit counts as theirs. If you, or an agent of yours, also commit under another name,
map it to yours in the repository's `.mailmap`. Without a name and an address in your git configuration, nothing is split.

## Disputed answers

The answer you dispute counts as before while the agent and model that wrote the quiz check it, which costs one more run.
The agent gets the question and its options, not which one the quiz calls right, and can only read, so it may be unable
to tell. The record keeps your choice as it was, with `disputed`, the
agent's `reason`, and `valid` once the check could tell; only `"valid": false` takes the question out of the score.

## Team prompt

Your own `prompt.md` wins where it differs from the repository's. You approve the repository's on each computer. That
guards against changes you have not seen, not against an agent that ignores its instructions.

## When something fails

- **`npx` stops with `EOVERRIDE`, or cannot find `dyk`**: npx reads the project you are in first, and a conflict in
  its `package.json` stops it before dyk starts. `npx --prefix / dyk-quiz` avoids that.
- **`env: node: No such file or directory`**: an installed `dyk` needs Node.js. With only Bun, use `bunx dyk-quiz`.
- **The skill gives you an HTML file instead of a link**: the agent could not start the local server. The quiz works,
  without your earlier scores, and is not recorded.
