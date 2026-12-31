---
name: didyouknow
description: Quiz the person on what agents changed in a repository. Reads the commits of a period and produces an interactive HTML quiz about behaviour and decisions, with a summary at the end. Use when the person asks to be quizzed or tested on recent changes, or wonders whether they know what they had agents build ("考我這週的改動", "我到底讓 agent 做了什麼", "do I know what changed"). Not for a plain changelog, commit summary or code review.
compatibility: Needs git, and Node.js 22.18 or later or Bun
---

Run `node <directory of this SKILL.md>/scripts/cli.ts guide <repository>` and follow what it prints. Where it says
`didyouknow`, run `node <directory of this SKILL.md>/scripts/cli.ts`. If node is missing or older than 22.18, use
`bun` in its place.

Use the repository the person named, or else the current one. A repository can carry a shared prompt,
`.didyouknow/prompt.md`; guide leaves it out until the person has seen its text and said yes. Never approve it
for them. That guards against unnoticed changes to the file, not against an agent that ignores its instructions.
When they name no period, tag or commit, run `collect` without
`--since`, tell them which range it covers, and when nothing is new, say so and ask whether they want a
period instead.
