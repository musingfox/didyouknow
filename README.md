# didyouknow

Agents changed your repository. Do you know what you ended up with? didyouknow has your agent read the
commits of a period and write a quiz about the behaviour and decisions in them. You answer it in a web
page, which ends with a summary of the changes and the ones you missed.

Needs git, and [Node.js](https://nodejs.org) 22.18 or later or [Bun](https://bun.sh).

## Install

The repository is one plugin with one skill, in the Claude Code format, which other agents read too.
`<source>` is `https://github.com/musingfox/didyouknow.git`.

| Agent | Commands |
|---|---|
| Claude Code | `claude plugin marketplace add <source>`, then `claude plugin install didyouknow@didyouknow` |
| Codex | `codex plugin marketplace add <source>`, then `codex plugin add didyouknow@didyouknow` |
| Grok Build | `grok plugin install <source> --trust` |
| Antigravity CLI | `agy plugin install <source>` |
| omp | `omp plugin marketplace add <source>`, then `omp plugin install didyouknow@didyouknow` |
| Any agent that reads `~/.agents/skills` | copy `skills/didyouknow` there |

## dyk, from the terminal

`dyk [repo]` has Codex, Claude Code, Grok Build, pi, omp, Antigravity CLI or OpenCode write the quiz without
an agent session: it asks the agent for the quiz, serves it, and opens it in your browser. Install it with
`npm install -g dyk-quiz`, or try it once in a repository with `npx --prefix / dyk-quiz`. `bun add -g dyk-quiz` and
`bunx dyk-quiz` do the same; on a computer with only Bun, use `bunx`, because an installed `dyk` starts Node.js.

`--prefix /` keeps npx from reading the project you are in. Without it, npx refuses to run any package in a
project whose `package.json` npm finds a conflict in, such as `EOVERRIDE`.

Like the skill, it covers what is new since your last finished quiz; `--since` takes `12h`, `7d`, `2w` or a date
such as `2026-01-31` instead.

With several installed, the first run in a terminal asks which one to use from now on, and saves the answer in
`~/.config/didyouknow/config.json` (under `$XDG_CONFIG_HOME` if set); remove `agent` there to be asked again.
`--agent` with `codex`, `claude`, `grok`, `pi`, `omp`, `agy` or `opencode` overrides it for one run. With only one
installed, dyk uses that one.

`--model` chooses the model of that agent and is passed to it unchanged; it does not choose the agent. An
example is `dyk --agent claude --model sonnet`. Without it, the agent uses your default model. When a
model cannot be used, dyk shows the agent's own message.

A commit can hold text that tries to give the agent orders, so dyk runs the agent without the means to act on
them. Codex runs in a read-only sandbox, with your configuration. The others can write no file, run no
command and call no MCP server or extension, and the repository's own instruction files, settings, hooks and
extensions are not loaded. What is left differs:

- Codex, Grok Build, pi and omp can read files outside the repository. The others are refused that.
- Claude Code runs without your settings, hooks, plugins, MCP servers and CLAUDE.md, apart from your default
  model; settings your organization manages still apply.
- pi, omp and OpenCode run without your extensions, plugins, MCP servers and skills. OpenCode still reads your
  global `AGENTS.md`, and before 2.2.3 it still loads your plugins.
- Grok Build and Antigravity CLI have no way to turn off your own hooks, which run as in any session, or your
  own rules and MCP servers, which the agent may see but not call.
- Grok Build, Antigravity CLI and OpenCode keep the session in their history.

## Use

Ask the agent: "Use didyouknow to quiz me on this repo's last 7 days." Name no period and the quiz covers
what is new since your last finished quiz of the repository, or the last 7 days if there is none.

Name the skill, as above. An agent with many skills installed may show its model only their names, and then
a plain "quiz me" gets a quiz the agent makes up on its own.

The agent serves the page on your own machine with `didyouknow serve`, and your answers are recorded in
`~/.local/state/didyouknow/<root commit>/` (under `$XDG_STATE_HOME` if set), one JSON file per quiz. The page
draws the scores of the earlier quizzes of the same repository from those local records, with wrong answers
and 我不知道 kept apart; open a column to see the questions you answered, your choices and the right answers.
Every quiz asks different things, so take the scores as a rough guide, not as measured progress. When the
agent cannot serve, you get a single offline HTML file instead, with no history in it, and nothing is
recorded.

On the results, 分享成績 makes a picture in the page, with your grade, score and counts, for you to download or
copy and post yourself; nothing is uploaded. It never holds a question, answer or commit, and holds the
repository's name only if you tick the box for it.

To keep the records elsewhere, such as in a folder that iCloud Drive or Dropbox syncs between your computers,
create that folder and name it in `~/.config/didyouknow/config.json` on each of them:

```json
{ "records": "~/Dropbox/didyouknow" }
```

Have the sync client keep that folder downloaded, because a record that is only online may fail to open.
Earlier records do not move by themselves: move the folders named after a root commit there. The records hold
the questions and answers about your code, so whoever can read that folder can read those. Approvals of shared
prompts stay on each computer.

Standing wishes about the questions go in `~/.config/didyouknow/prompt.md`, as plain text. A team can share
its own in `.didyouknow/prompt.md` at the top of the repository. Your agent shows you that text and asks before
it uses it, and asks again when the text changes; your own file wins where the two differ. The approval guards
against changes you have not seen, not against an agent that ignores its instructions.

The agent sends the commits and diffs it reads to its own model provider. The correct answers are only as
reliable as that agent; every question cites its commits so you can check.
