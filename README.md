# didyouknow

Agents changed your repository. Do you know what you ended up with? didyouknow has your agent read the
commits of a period and write a quiz about the behaviour and decisions in them. You answer it in a web
page, which ends with a summary of the changes and the ones you missed.

Needs git and [Bun](https://bun.sh).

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

`dyk [repo]` has [Codex](https://developers.openai.com/codex) or [Claude Code](https://code.claude.com/docs)
write the quiz without an agent session: it asks the agent for the quiz, serves it, and opens it in your
browser. It takes `--since` as `didyouknow collect` does. It is not published, so run it from a clone:
`bun <clone>/cli/dyk.ts <repo>`, or `bun link` in the clone to have `dyk` on your PATH.

With both installed, the first run in a terminal asks which one to use from now on, and saves the answer in
`~/.config/didyouknow/config.json` (under `$XDG_CONFIG_HOME` if set); delete that file to be asked again.
`--agent codex` or `--agent claude` overrides it for one run. With only one installed, dyk uses that one.

`--model` chooses the model of that agent and is passed to it unchanged; it does not choose the agent. An
example is `dyk --agent claude --model sonnet`. Without it, the agent uses your default model. When a
model cannot be used, dyk shows the agent's own message.

Codex runs in a read-only sandbox, with your configuration. Claude Code gets no tool that writes or runs
commands, only Read, Grep and Glob, confined to the repository and dyk's temporary files. Apart from
your default model, it runs without your settings, hooks, plugins, MCP servers and CLAUDE.md, or the repository's; settings your organization manages
still apply.

## Use

Ask the agent: "Use didyouknow to quiz me on this repo's last 7 days." Name no period and the quiz covers
what is new since your last finished quiz of the repository, or the last 7 days if there is none.

Name the skill, as above. An agent with many skills installed may show its model only their names, and then
a plain "quiz me" gets a quiz the agent makes up on its own.

The agent serves the page on your own machine with `didyouknow serve`, and your answers are recorded in
`~/.local/state/didyouknow/<root commit>/` (under `$XDG_STATE_HOME` if set), one JSON file per quiz. When
it cannot serve, you get a single offline HTML file instead, and nothing is recorded.

Standing wishes about the questions go in `~/.config/didyouknow/prompt.md`, as plain text. A team can share
its own in `.didyouknow/prompt.md` at the top of the repository. Your agent shows you that text and asks before
it uses it, and asks again when the text changes; your own file wins where the two differ. The approval guards
against changes you have not seen, not against an agent that ignores its instructions.

The agent sends the commits and diffs it reads to its own model provider. The correct answers are only as
reliable as that agent; every question cites its commits so you can check.
