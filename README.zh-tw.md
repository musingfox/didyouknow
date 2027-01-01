![agent 改了什麼，你知道嗎？](https://raw.githubusercontent.com/musingfox/didyouknow/main/docs/hero.zh-tw.png)

# didyouknow

[English](https://github.com/musingfox/didyouknow/blob/main/README.md) | 繁體中文

[![npm](https://img.shields.io/npm/v/dyk-quiz?color=f76b15)](https://www.npmjs.com/package/dyk-quiz)
[![Node.js 22.18+](https://img.shields.io/badge/node-22.18%2B-f76b15)](https://nodejs.org)
[![License: MIT](https://img.shields.io/badge/license-MIT-f76b15)](https://github.com/musingfox/didyouknow/blob/main/LICENSE)

didyouknow 會請 agent 讀過最近的 commit，出題考你：專案現在怎麼運作、做了哪些決定、拿掉了什麼。每一題都有解說，並附上相關的 commit。repo 裡還有別人的改動時，會分成「你做的」和「別人做的」來出題和計分。

| 作答 | 看看漏了什麼 |
|---|---|
| ![答錯的一題，附上正確答案、解說和 commit](https://raw.githubusercontent.com/musingfox/didyouknow/main/docs/question.png) | ![結果頁：評語、分數和這段時間的改動](https://raw.githubusercontent.com/musingfox/didyouknow/main/docs/results.png) |

## 快速開始

你需要 git、[Node.js](https://nodejs.org) 22.18 以上，以及至少一個已經登入的 agent：Codex、Claude Code、Grok Build、pi、omp、Antigravity CLI 或 OpenCode。

```sh
npm install -g dyk-quiz
cd your-repository
dyk
```

如果你裝了好幾個 agent，第一次執行會問你要用哪一個。題目出好後，測驗會在瀏覽器打開。

想先試試看，不必安裝：

```sh
npx --prefix / dyk-quiz
```

用 Bun 的話，執行 `bunx dyk-quiz`。

## 使用方式

| 指令 | 作用 |
|---|---|
| `dyk` | 考上次完成測驗之後的新改動；第一次則考最近 7 天 |
| `dyk ~/code/shop` | 改考另一個 repo |
| `dyk --since 2w` | 指定期間：`12h`、`7d`、`2w`，或 `2026-01-31` 這樣的日期 |
| `dyk --since v1.2.0` | 考某個 tag 或 commit 之後，到目前 checkout 的 commit 為止的改動 |
| `dyk --agent claude` | 這次改用另一個 agent：`codex`、`claude`、`grok`、`pi`、`omp`、`agy` 或 `opencode` |
| `dyk --model sonnet` | 改用該 agent 的另一個模型 |

`dyk` 預設用繁體中文出題。想用其他語言，寫在[你的 prompt 檔](#調整題目與設定)裡就可以。

## 在 agent 裡使用

先安裝 plugin，再對 agent 說：**「用 didyouknow 考我這個 repo 最近 7 天的改動。」** 不說出名字，agent 可能會自己隨意出題。

| Agent | 安裝 |
|---|---|
| Claude Code | `claude plugin marketplace add https://github.com/musingfox/didyouknow.git`<br>`claude plugin install didyouknow@didyouknow` |
| Codex | `codex plugin marketplace add https://github.com/musingfox/didyouknow.git`<br>`codex plugin add didyouknow@didyouknow` |
| Grok Build | `grok plugin install https://github.com/musingfox/didyouknow.git --trust` |
| Antigravity CLI | `agy plugin install https://github.com/musingfox/didyouknow.git` |
| omp | `omp plugin marketplace add https://github.com/musingfox/didyouknow.git`<br>`omp plugin install didyouknow@didyouknow` |
| 其他會讀 `~/.agents/skills` 的 agent | 把 `skills/didyouknow` 複製到那裡 |

## 調整題目與設定

| 檔案 | 用途 |
|---|---|
| `~/.config/didyouknow/prompt.md` | 你對題目的要求，用一般文字寫就好 |
| repo 裡的 `.didyouknow/prompt.md` | 團隊共用的要求。第一次使用前會先問你，內容改變時會再問一次 |
| `~/.config/didyouknow/config.json` | `agent` 是預設的 agent，`records` 是存放紀錄的資料夾 |

## 隱私

- agent 會把讀到的 commit 和 diff 傳給它自己的模型供應商。
- 測驗頁在你的電腦上執行，不會上傳任何東西。作答紀錄存在 `~/.local/state/didyouknow/`。
- agent 可能出錯，有疑問時請查看題目附上的 commit。不同意答案時，按「我對答案有異議」：`dyk` 會讓 agent 對照程式碼查證，確定題目有錯就不計分。skill 目前只會記錄下來。

各 agent 的權限、紀錄同步和疑難排解，請看[參考文件（英文）](https://github.com/musingfox/didyouknow/blob/main/docs/reference.md)。

## 參與開發

歡迎開 [issue](https://github.com/musingfox/didyouknow/issues) 和 pull request。開始之前請先看 [AGENTS.md（英文）](https://github.com/musingfox/didyouknow/blob/main/AGENTS.md)。安全性問題請[私下回報](https://github.com/musingfox/didyouknow/security/advisories/new)。

## 授權

[MIT](https://github.com/musingfox/didyouknow/blob/main/LICENSE)
