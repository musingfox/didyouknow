![Your agents changed it. Did you know?](https://raw.githubusercontent.com/musingfox/didyouknow/main/docs/hero.png)

# didyouknow

English | [繁體中文](https://github.com/musingfox/didyouknow/blob/main/README.zh-tw.md)

[![npm](https://img.shields.io/npm/v/dyk-quiz?color=f76b15)](https://www.npmjs.com/package/dyk-quiz)
[![Node.js 22.18+](https://img.shields.io/badge/node-22.18%2B-f76b15)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-f76b15)](https://github.com/musingfox/didyouknow/blob/main/LICENSE)

Agents write your commits. didyouknow has an agent read them back and quiz you on what the project does now, what
was decided and what was removed. You answer in your browser, and each answer comes with an explanation and the
commits that prove it.

| Answer | See what you missed |
|---|---|
| ![A question answered wrong, with the right answer, an explanation and its commit](https://raw.githubusercontent.com/musingfox/didyouknow/main/docs/question.png) | ![The results: a grade, a score and the changes of the period](https://raw.githubusercontent.com/musingfox/didyouknow/main/docs/results.png) |

The page is in Traditional Chinese, and so are the questions `dyk` asks. For questions in another language, say so in
[your prompt file](#make-it-yours); inside your agent, they follow the language you use with it.

## Quick start

You need git, [Node.js](https://nodejs.org) 22.18 or later, and one of these agents, signed in: Codex, Claude Code,
Grok Build, pi, omp, Antigravity CLI or OpenCode.

```sh
npm install -g dyk-quiz
cd your-repository
dyk
```

If you have several agents, the first run asks which one to use. The quiz then opens in your browser.

To try it without installing:

```sh
npx --prefix / dyk-quiz
```

With Bun, use `bunx dyk-quiz`.

## Usage

| Command | What it does |
|---|---|
| `dyk` | Quizzes you on what is new since your last finished quiz, or on the last 7 days the first time |
| `dyk ~/code/shop` | Uses another repository |
| `dyk --since 2w` | Covers a period: `12h`, `7d`, `2w` or a date such as `2026-01-31` |
| `dyk --agent claude` | Uses another agent this time: `codex`, `claude`, `grok`, `pi`, `omp`, `agy` or `opencode` |
| `dyk --model sonnet` | Uses another model of that agent |

Not sure about an answer? Choose 我不知道 ("I don't know"). It is counted apart from a wrong answer.

## Use it inside your agent

Install the plugin, then ask: **"Use didyouknow to quiz me on this repo's last 7 days."** Say the name, or the agent
may make up a quiz of its own.

| Agent | Install |
|---|---|
| Claude Code | `claude plugin marketplace add https://github.com/musingfox/didyouknow.git`<br>`claude plugin install didyouknow@didyouknow` |
| Codex | `codex plugin marketplace add https://github.com/musingfox/didyouknow.git`<br>`codex plugin add didyouknow@didyouknow` |
| Grok Build | `grok plugin install https://github.com/musingfox/didyouknow.git --trust` |
| Antigravity CLI | `agy plugin install https://github.com/musingfox/didyouknow.git` |
| omp | `omp plugin marketplace add https://github.com/musingfox/didyouknow.git`<br>`omp plugin install didyouknow@didyouknow` |
| Others that read `~/.agents/skills` | Copy `skills/didyouknow` there |

## Make it yours

| File | What it sets |
|---|---|
| `~/.config/didyouknow/prompt.md` | Your wishes for the questions, in plain text |
| `.didyouknow/prompt.md` in a repository | The team's wishes. You are asked before they are used, and again when they change |
| `~/.config/didyouknow/config.json` | `agent`: your default agent. `records`: the folder for your results |

## Privacy

- The agent sends the commits and diffs it reads to its own model provider.
- The page runs on your computer, and your answers stay there, in `~/.local/state/didyouknow/`.
- 分享成績 ("share my score") makes a picture for you to post yourself. Nothing is uploaded.
- An agent can be wrong. Every question cites its commits, so you can check.

The [reference](https://github.com/musingfox/didyouknow/blob/main/docs/reference.md) has what each agent is allowed to do, how to sync your records, and
help when something fails.

## Contributing

[Issues](https://github.com/musingfox/didyouknow/issues) and pull requests are welcome.
[AGENTS.md](https://github.com/musingfox/didyouknow/blob/main/AGENTS.md) explains how to run, test and change the
project, for people and agents alike.

## License

[MIT](https://github.com/musingfox/didyouknow/blob/main/LICENSE)
