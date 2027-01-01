import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Collection } from "../skills/didyouknow/scripts/collect.ts";
import { render } from "../skills/didyouknow/scripts/render.ts";

setDefaultTimeout(120_000);

const cli = join(import.meta.dir, "../skills/didyouknow/scripts/cli.ts");
/** serve with a review that waits for a file named after the question, and finds what is in it. */
const reviewing = `
  import { existsSync, readFileSync } from "node:fs";
  import { serve } from ${JSON.stringify(join(import.meta.dir, "../skills/didyouknow/scripts/serve.ts"))};
  const [commits, quiz, state, home] = process.argv.slice(1);
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const review = async ({ question }) => {
    const path = home + "/" + question;
    while (!existsSync(path)) await new Promise((resolve) => setTimeout(resolve, 20));
    const found = read(path);
    if (found.fail) throw new Error(found.fail);
    return found;
  };
  console.log(await serve(read(commits), read(quiz), state, { review }));
`;
const sha = "a".repeat(40);
const collection: Collection = {
  repo: "/work/project",
  root: "b".repeat(40),
  head: sha,
  since: "2026-01-01T12:00:00.000Z",
  until: "2026-01-08T12:00:00.000Z",
  commits: [{ sha, date: "2026-01-05T12:00:00.000Z", subject: "the subject", body: "", files: [] }],
};
const servers: ChildProcess[] = [];
let work: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "didyouknow-page-"));
});
afterAll(() => {
  for (const server of servers) server.kill();
  rmSync(work, { recursive: true, force: true });
});

const quizOf = (count: number) => ({
  summary: [{ title: "the change", detail: "the detail", commits: [sha] }],
  questions: Array.from({ length: count }, (_, n) => ({ question: `question ${n + 1}`, answer: "right", distractors: ["wrong", "other"], explanation: `reason ${n + 1}`, area: "前端", module: "the page", commits: [sha] })),
});

async function offline(quiz: unknown) {
  const path = join(mkdtempSync(join(work, "offline-")), "quiz.html");
  writeFileSync(path, await render(collection, quiz));
  return pathToFileURL(path).href;
}

async function served(quiz: unknown, { from = collection, earlier = [] as unknown[], reviews = false } = {}) {
  const home = mkdtempSync(join(work, "served-"));
  const directory = join(home, "didyouknow", from.root!);
  mkdirSync(directory, { recursive: true });
  earlier.forEach((record, n) => writeFileSync(join(directory, `earlier-${n}.json`), JSON.stringify(record)));
  const [commitsPath, quizPath] = [join(home, "commits.json"), join(home, "quiz.json")];
  writeFileSync(commitsPath, JSON.stringify(from));
  writeFileSync(quizPath, JSON.stringify(quiz));
  const args = reviews ? ["--input-type=module", "-e", reviewing, commitsPath, quizPath, join(home, "didyouknow"), home] : [cli, "serve", commitsPath, quizPath];
  const server = spawn("node", args, { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home } });
  servers.push(server);
  const exited = new Promise((resolve) => server.on("exit", resolve));
  const url = await new Promise<string>((resolve, reject) => {
    let out = "";
    server.stdout.on("data", (chunk) => (out += chunk).includes("\n") && resolve(out.trim()));
    server.on("error", reject).on("exit", () => reject(new Error("the server ended before it printed a URL")));
  });
  const recorded = () => {
    const name = readdirSync(directory).find((n) => n.endsWith(".json") && !n.startsWith("earlier-"));
    return name && JSON.parse(readFileSync(join(directory, name), "utf8"));
  };
  // Renamed into place, so that it is never read half written.
  const find = (question: string, found: object) => {
    writeFileSync(join(home, "found"), JSON.stringify(found));
    renameSync(join(home, "found"), join(home, question));
  };
  return { url, directory, server, exited, recorded, find };
}

async function eventually(check: () => void | Promise<void>) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
    }
    await Bun.sleep(20);
  }
}

class Page {
  view: Bun.WebView;
  constructor(view: Bun.WebView) {
    this.view = view;
  }

  /** What each match shows, as one line. */
  shown(selector: string) {
    return this.view.evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.innerText.replace(/\\s+/g, " ").trim())`);
  }

  names(selector: string) {
    return this.view.evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.ariaLabel)`);
  }

  async options() {
    return (await this.shown(".option")).map((option) => option.replace(/^\d+ /, "")).sort();
  }

  async click(selector: string, text: string) {
    const path = await this.view.evaluate<string | null>(`(() => {
      let node = [...document.querySelectorAll(${JSON.stringify(selector)})].find((n) => n.innerText.includes(${JSON.stringify(text)}));
      if (!node) return null;
      const steps = [];
      for (; node.parentElement; node = node.parentElement) steps.unshift(\`:nth-child(\${[...node.parentElement.children].indexOf(node) + 1})\`);
      return [":root", ...steps].join(" > ");
    })()`);
    if (path === null) throw new Error(`No ${selector} shows "${text}"`);
    await this.view.scrollTo(path);
    await this.view.click(path);
  }

  async press(key: string, autoRepeat = false) {
    const code = /^\d$/.test(key) ? `Digit${key}` : key.length === 1 ? `Key${key.toUpperCase()}` : key;
    const text = key === "Enter" ? "\r" : key.length === 1 ? key : undefined;
    const windowsVirtualKeyCode = { Enter: 13, Escape: 27 }[key] ?? key.toUpperCase().charCodeAt(0);
    await this.view.cdp("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key, code, text, windowsVirtualKeyCode, autoRepeat });
    if (!autoRepeat) await this.view.cdp("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode });
  }

  /** null is 我不知道. */
  async answer(choice: string | null) {
    const at = (await this.shown(".option .text")).indexOf(choice ?? "");
    await this.press(choice === null ? "0" : String(at + 1));
  }
}

async function visit(url: string, act: (page: Page) => Promise<void>, failedRequests: string[] = []) {
  const errors: unknown[] = [];
  const requests: string[] = [];
  await using view = new Bun.WebView({
    width: 1280,
    height: 1000,
    // Never the person's own running browser.
    backend: { type: "chrome", url: false },
    console: (type, ...args) => type === "error" && errors.push(args),
  });
  await view.navigate("about:blank");
  const on = <T>(type: string, listener: (data: T) => void) => view.addEventListener(type, (event) => listener((event as unknown as { data: T }).data));
  on<{ exceptionDetails: { exception?: { description?: string } } }>("Runtime.exceptionThrown", ({ exceptionDetails }) => errors.push(exceptionDetails.exception?.description));
  on<{ entry: { level: string; text: string } }>("Log.entryAdded", ({ entry }) => entry.level === "error" && errors.push(entry.text));
  on<{ request: { url: string } }>("Network.requestWillBeSent", ({ request }) => requests.push(request.url));
  for (const domain of ["Runtime", "Log", "Network"]) await view.cdp(`${domain}.enable`);
  await view.navigate(url);
  await act(new Page(view));
  // What the page did before this has been reported once it answers; only a failed request may come later.
  await view.evaluate("0");
  expect(requests).toContain(url);
  expect(requests.filter((to) => to !== url && !/^(data|blob):/.test(to))).toEqual([]);
  await eventually(() => expect(errors.length).toBeGreaterThanOrEqual(failedRequests.length));
  // How Chrome reports the request a stopped server held open depends on the platform.
  const reported = errors.map((error) => (typeof error === "string" ? error.replace(/ERR_(INCOMPLETE_CHUNKED_ENCODING|EMPTY_RESPONSE|CONNECTION_RESET)/, "ERR_CONNECTION_REFUSED") : error));
  expect(reported).toEqual(failedRequests.map((reason) => `Failed to load resource: ${reason}`));
}

test("a right answer, a wrong answer and 我不知道 are shown and recorded as three different things", async () => {
  const { url, recorded, exited } = await served(quizOf(3));
  const answers = [
    { choice: "right", button: ".option", verdict: "你知道這件事", options: ["other", "right 你選對了", "wrong"], word: "知道", record: { chosen: "right", correct: true } },
    { choice: "wrong", button: ".option", verdict: "和你想的不一樣", options: ["other", "right 實際上", "wrong 你選的"], word: "答錯", record: { chosen: "wrong", correct: false } },
    { choice: "我不知道", button: ".btn", verdict: "現在你知道了", options: ["other", "right 實際上", "wrong"], word: "不知道", record: { chosen: null, correct: false } },
  ];
  await visit(url, async (page) => {
    for (const [n, { choice, button, verdict, options, word, record }] of answers.entries()) {
      expect(await page.shown(".place, h1")).toEqual([`第 ${n + 1} 題，共 3 題，前端／the page`, `question ${n + 1}`]);
      await page.click(button, choice);
      expect(await page.shown(".verdict")).toEqual([verdict]);
      expect(await page.options()).toEqual(options);
      expect(await page.shown(".why, .sources code, .sources span")).toEqual([`reason ${n + 1}`, sha.slice(0, 10), "the subject"]);
      expect((await page.names(".jump"))[n]).toBe(`第 ${n + 1} 題，${word}，question ${n + 1}`);
      await eventually(() => expect(recorded()?.questions[n]).toMatchObject(record));
      await page.click(".btn", n < 2 ? "下一題" : "看結果");
    }
    expect(await page.shown(".tally h1, .tally .legend li")).toEqual(["3 件事裡，你知道 1 件", "知道 1 題", "不知道 1 題", "答錯 1 題"]);
    expect(await page.shown(".back")).toEqual(["知道 question 1", "答錯 question 2 right", "不知道 question 3 right"]);
    await eventually(async () => expect(await page.shown(".percent")).toEqual(["33%"]));
  });
  expect(await exited).toBe(0);
  expect(recorded().finishedAt).not.toBeNull();
});

test("a disputed answer counts as before until the review finds the question wrong, and what it finds is shown", async () => {
  const { url, recorded, exited, find } = await served(quizOf(5), { reviews: true });
  await visit(url, async (page) => {
    for (let n = 1; n <= 4; n++) {
      await page.answer("wrong");
      await page.click(".btn", "我對答案有異議");
      expect(await page.shown(".verdict, .why")).toEqual(["和你想的不一樣", `reason ${n}`, "agent 正在讀程式碼查證，分數先不變。你可以繼續作答。"]);
      await page.press("Enter");
    }
    find("question 1", { valid: false, reason: "found 1" });
    await eventually(async () => expect(await page.shown("#news p")).toEqual(["第 1 題查證後，題目有錯，這題不計分。 看說明"]));
    expect(await page.shown("h1")).toEqual(["question 5"]);
    await page.answer("right");
    await page.press("Enter");
    expect(await page.shown(".tally h1, .tally .legend li")).toEqual(["4 件事裡，你知道 1 件", "知道 1 題", "不知道 0 題", "答錯 3 題", "題目有錯 1 題"]);
    expect(await page.names(".tally .split")).toEqual(["答對率 25%"]);
    expect(await page.shown(".back")).toContain("題目有錯 question 1");

    await page.click("#news .btn", "看說明");
    expect(await page.shown("#news p")).toEqual([]);
    expect(await page.shown(".verdict, .why")).toEqual(["題目有錯，這題不計分", "found 1"]);
    expect(await page.options()).toEqual(["other", "right 題目的答案", "wrong 你選的"]);
    expect((await page.shown(".btn")).filter((text) => text.includes("異議"))).toEqual([]);

    const shows = [{ found: { valid: true, reason: "found 2" }, text: "查證後，題目沒有錯。 found 2" }, { found: { reason: "found 3" }, text: "查證後還無法確定，這題照樣計分。 found 3" }, { found: { fail: "no model" }, text: "查證沒有完成，這題照樣計分。 no model" }];
    for (const [n, { found, text }] of shows.entries()) {
      await page.press("j");
      find(`question ${n + 2}`, found);
      await eventually(async () => expect(await page.shown(".verdict, .why")).toEqual(["和你想的不一樣", `reason ${n + 2}`, text]));
    }
    await page.press("Enter");
    expect(await page.shown(".tally h1")).toEqual(["4 件事裡，你知道 1 件"]);
    await page.view.navigate("about:blank");
  });
  expect(await exited).toBe(0);
  const kept = recorded().questions.map(({ chosen, disputed, valid, reason }: Record<string, unknown>) => ({ chosen, disputed, valid, reason }));
  expect(kept).toEqual([{ chosen: "wrong", disputed: true, valid: false, reason: "found 1" }, { chosen: "wrong", disputed: true, valid: true, reason: "found 2" }, { chosen: "wrong", disputed: true, reason: "found 3" }, { chosen: "wrong", disputed: true }, { chosen: "right" }]);
});

test("questions about one's own changes come first, apart from those about others' changes", async () => {
  const other = "c".repeat(40);
  const from = { ...collection, commits: [{ ...collection.commits[0]!, mine: true }, { ...collection.commits[0]!, sha: other, mine: false }] };
  const [first, second, third] = quizOf(3).questions;
  const quiz = { ...quizOf(1), questions: [{ ...first, commits: [other] }, { ...second, commits: [sha, other] }, third] };
  const old = { question: "old", answer: "right", chosen: "right", correct: true };
  const { url, recorded, find } = await served(quiz, { from, reviews: true, earlier: [{ startedAt: "2020-01-15T12:00:00.000Z", questions: [{ ...old, mine: true }, { ...old, mine: false }] }] });
  await visit(url, async (page) => {
    expect(await page.shown(".side > h2, .list li")).toEqual(["你做的", "1 question 3", "別人做的", "2 question 1", "3 question 2"]);
    expect(await page.shown(".place, h1")).toEqual(["第 1 題，共 3 題，你做的，前端／the page", "question 3"]);
    await page.answer("right");
    await page.press("Enter");
    expect(await page.shown(".place")).toEqual(["第 2 題，共 3 題，別人做的，前端／the page"]);
    await page.answer("right");
    await page.press("Enter");
    await page.answer("wrong");
    await page.press("Enter");
    expect(await page.shown(".whose")).toEqual(["你做的 1 題，知道 1 題；別人做的 2 題，知道 1 題"]);
    await page.click(".jump", "question 3");
    await page.click(".btn", "我對答案有異議");
    find("question 3", { valid: false, reason: "found" });
    await eventually(async () => expect((await page.shown(".verdict"))[0]).toBe("題目有錯，這題不計分"));
    await page.press("Enter");
    expect(await page.shown(".whose")).toEqual(["別人做的 2 題，知道 1 題"]);
    await page.click(".visit", "100%");
    expect(await page.shown(".change .place")).toEqual(["你做的", "別人做的"]);
  });
  expect(recorded().questions.map(({ question, mine }: Record<string, unknown>) => [question, mine])).toEqual([["question 3", true], ["question 1", false], ["question 2", false]]);
  const path = join(work, "sent.html");
  writeFileSync(path, await render(from, quiz));
  await visit(pathToFileURL(path).href, async (page) => {
    expect(await page.shown(".side > h2, .place")).toEqual(["題目", "第 1 題，共 3 題，前端／the page"]);
  });
});

test("a review that ends while the results or an earlier quiz are open changes the score, and withdrawing brings no news", async () => {
  const { url, find } = await served(quizOf(3), {
    reviews: true,
    earlier: [{ startedAt: "2020-01-15T12:00:00.000Z", questions: [
      { question: "wrong question", answer: "right", chosen: "wrong", correct: false, disputed: true, valid: false, reason: "why wrong", explanation: "not so" },
      { question: "open question", answer: "right", chosen: "right", correct: true, disputed: true },
      { question: "unsettled question", answer: "right", chosen: "right", correct: true, disputed: true, reason: "why open" },
      { question: "sound question", answer: "right", chosen: "right", correct: true, disputed: true, valid: true },
    ] }],
  });
  await visit(url, async (page) => {
    for (const again of [false, false, true]) {
      await page.answer("wrong");
      await page.click(".btn", "我對答案有異議");
      if (again) await page.click(".btn", "收回異議");
      await page.press("Enter");
    }
    expect(await page.shown(".tally h1")).toEqual(["3 件事裡，你知道 0 件"]);
    find("question 3", { valid: true, reason: "found 3" });
    find("question 1", { valid: false, reason: "found 1" });
    await eventually(async () => expect(await page.shown(".tally h1")).toEqual(["2 件事裡，你知道 0 件"]));

    await page.click(".visit", "100%");
    expect(await page.shown("h1, .change .verdict, .why")).toEqual(["3 件事裡，你知道 3 件", "題目有錯，這題不計分", "why wrong", "你知道這件事", "你對答案有異議。還沒有查證出結論。", "你知道這件事", "你對答案有異議。查證後還無法確定，這題照樣計分。 why open", "你知道這件事", "你對答案有異議。查證後，題目沒有錯。"]);
    find("question 2", { valid: false, reason: "found 2" });
    await Bun.sleep(200);
    expect(await page.shown("h1")).toEqual(["3 件事裡，你知道 3 件"]);
    await page.press("Escape");
    await eventually(async () => expect(await page.shown(".tally h1")).toEqual(["1 件事裡，你知道 0 件"]));
    expect(await page.shown("#news p")).toEqual(["第 1 題查證後，題目有錯，這題不計分。 看說明", "第 2 題查證後，題目有錯，這題不計分。 看說明"]);
  });
});

test("without a review a dispute is only recorded, and an offline page takes none", async () => {
  const { url, recorded } = await served(quizOf(1));
  await visit(url, async (page) => {
    await page.answer("wrong");
    await page.click(".btn", "我對答案有異議");
    expect(await page.shown(".why")).toEqual(["reason 1", "你的異議已經記下來，分數不變。這次測驗不會查證，想知道結果可以請 agent 幫你查。"]);
    await eventually(() => expect(recorded().questions[0].disputed).toBe(true));
    await page.press("Enter");
    expect(await page.shown(".tally h1")).toEqual(["1 件事裡，你知道 0 件"]);
    expect((await page.shown(".tally + .why"))[0]).toEndWith("看完後關掉這個頁面就好，程式會自己結束。");
  });
  await visit(await offline(quizOf(1)), async (page) => {
    await page.answer("wrong");
    expect(await page.shown(".acts .btn")).toEqual(["看結果"]);
    await page.press("Enter");
    expect((await page.shown(".tally + .why"))[0]).toEndWith("選一題可以回去看解說。");
  });
});

test("the person is told when a dispute was not saved, or its review was cut off", async () => {
  const { url, server, exited } = await served(quizOf(2), { reviews: true });
  await visit(url, async (page) => {
    await page.answer("right");
    await page.click(".btn", "我對答案有異議");
    await page.press("Enter");
    await page.answer("right");
    await eventually(async () => expect(await page.shown("[role=alert]")).toEqual([""]));
    server.kill();
    await exited;
    await eventually(async () => expect(await page.shown("#news p")).toEqual(["第 1 題查證沒有完成，這題照樣計分。 看說明"]));
    await page.click(".btn", "我對答案有異議");
    await eventually(async () => expect(await page.shown("[role=alert]")).toEqual(["第 2 題的異議沒有記錄下來。可以繼續作答。"]));
    expect(await page.shown(".why")).toEqual(["reason 2", "查證沒有完成，這題照樣計分。 dyk 沒有收到你的異議。"]);
  }, ["net::ERR_CONNECTION_REFUSED", "net::ERR_CONNECTION_REFUSED"]);
});

test("HTML in the quiz, the commits and the earlier quizzes is shown as text and runs nothing", async () => {
  const html = (name: string) => `<b>${name}</b> <!-- <script>ran()</script> <img src=x onerror=ran()>`;
  const repo = "<img src=x onerror=ran()>";
  const quiz = {
    summary: [{ title: html("title"), detail: html("detail"), commits: [sha] }],
    questions: [{ question: html("question"), answer: html("answer"), distractors: [html("distractor")], explanation: html("explanation"), area: "其他", module: html("module"), commits: [sha] }],
  };
  const old = { question: html("old question"), answer: html("old answer"), chosen: html("old choice"), correct: false, explanation: html("old explanation"), distractors: [html("old distractor")], area: html("old area"), module: html("old module") };
  const { url } = await served(quiz, {
    from: { ...collection, repo: `/work/${repo}`, commits: [{ ...collection.commits[0]!, subject: html("subject") }] },
    earlier: [{ startedAt: "2020-01-15T12:00:00.000Z", questions: [old, { ...old, chosen: old.answer, correct: true }] }],
  });
  await visit(url, async (page) => {
    const reads = async (...names: string[]) => {
      const [all] = await page.shown("body");
      for (const text of [repo, ...names.map(html)]) expect(all).toContain(text);
    };
    await reads("question", "answer", "distractor");
    await page.answer(html("distractor"));
    await reads("module", "question", "answer", "distractor", "explanation", "subject");
    await page.press("Enter");
    await page.click("summary", "1 個 commit");
    await reads("title", "detail", "question", "answer", "subject");
    await page.click(".btn", "分享成績");
    await eventually(async () => expect(await page.shown("dialog[open] h2")).toEqual(["分享成績"]));
    await page.click("label", "放上 repository 名稱");
    expect((await page.names("canvas"))[0]).toEndWith(repo);
    await page.click(".btn", "關閉");
    await page.click(".visit", "50%");
    await reads("old area", "old module", "old question", "old answer", "old choice", "old explanation", "old distractor");
  });
});

test("the result names the level that was reached, and never a higher number", async () => {
  for (const [known, total, percent, level] of [
    [0, 10, 0, "靈魂出竅"],
    [2, 10, 20, "靈魂出竅"],
    [3, 10, 30, "還在暖機"],
    [5, 10, 50, "還在暖機"],
    [29, 50, 58, "還在暖機"],
    [6, 10, 60, "掌握大半"],
    [8, 9, 88, "掌握大半"],
    [9, 10, 90, "瞭若指掌"],
    [10, 10, 100, "瞭若指掌"],
  ] as const) {
    await visit(await offline(quizOf(total)), async (page) => {
      for (let n = 0; n < total; n++) {
        await page.answer(n < known ? "right" : "wrong");
        await page.press("Enter");
      }
      expect(await page.shown(".grade, .tally h1")).toEqual([level, `${total} 件事裡，你知道 ${known} 件`]);
      expect(await page.names(".tally .split")).toEqual([`答對率 ${percent}%`]);
    });
  }
});

test("earlier quizzes are listed newest first, and one can be opened and left again", async () => {
  const question = { question: "q", answer: "right", distractors: ["wrong", "other"], explanation: "why", area: "後端", module: "M" };
  const { url } = await served(quizOf(2), {
    earlier: [
      { startedAt: "2019-01-15T12:00:00.000Z", questions: Array.from({ length: 50 }, (_, n) => ({ ...question, chosen: n < 29 ? "right" : "wrong", correct: n < 29 })) },
      { startedAt: "2020-01-15T12:00:00.000Z", questions: [{ ...question, chosen: "right", correct: true }] },
      { startedAt: "2021-03-15T12:00:00.000Z", questions: [{ ...question, question: "missed", chosen: "wrong", correct: false }, { ...question, question: "skipped", chosen: null, correct: false }, { ...question, question: "known", chosen: "right", correct: true }, { ...question, question: "secret", chosen: null, correct: null }] },
    ],
  });
  await visit(url, async (page) => {
    expect(await page.shown(".visit b")).toEqual(["25%", "100%", "58%"]);
    expect((await page.names(".visit"))[0]).toEndWith("，4 題裡知道 1 題、不知道 1 題、答錯 1 題、沒答 1 題，25%，沒答完");
    await page.click(".visit", "25%");
    expect(await page.shown("h1, .change h2, .change .verdict")).toEqual(["4 件事裡，你知道 1 件", "missed", "和你想的不一樣", "skipped", "你選了「我不知道」", "known", "你知道這件事"]);
    expect((await page.shown("body"))[0]).not.toContain("secret");
    await page.press("Escape");
    expect(await page.shown("h1")).toEqual(["question 1"]);
    for (const choice of ["right", "wrong"]) {
      await page.answer(choice);
      await page.press("Enter");
    }
    expect((await page.shown(".visit"))[0]).toBe("50% 這次");
  });
});

test("the person is told which answers were not saved, and can go on", async () => {
  const { url, directory, server, exited, recorded } = await served(quizOf(3));
  await visit(url, async (page) => {
    chmodSync(directory, 0o500);
    await page.answer("right");
    await eventually(async () => expect(await page.shown("[role=alert]")).toEqual(["第 1 題的答案沒有記錄下來。可以繼續作答。"]));
    chmodSync(directory, 0o700);
    await page.press("Enter");
    await page.answer("right");
    await eventually(() => expect(recorded()?.questions[1].chosen).toBe("right"));
    server.kill();
    await exited;
    await page.press("Enter");
    await page.answer("right");
    await eventually(async () => expect(await page.shown("[role=alert]")).toEqual(["第 1、3 題的答案沒有記錄下來。可以繼續作答。"]));
    await page.press("Enter");
    expect(await page.shown(".tally h1")).toEqual(["3 件事裡，你知道 3 件"]);
  }, ["the server responded with a status of 500 (Internal Server Error)", "net::ERR_CONNECTION_REFUSED", "net::ERR_CONNECTION_REFUSED"]);
});

test("the offline page works without a server and tries to save nothing", async () => {
  await visit(await offline(quizOf(2)), async (page) => {
    expect(await page.shown("#repo, .visit")).toEqual(["project"]);
    await page.click(".option", "right");
    await page.click(".btn", "下一題");
    await page.click(".btn", "我不知道");
    await page.click(".btn", "看結果");
    expect(await page.shown("[role=alert], .tally h1")).toEqual(["", "2 件事裡，你知道 1 件"]);
  });
});

test("a reload starts the page over, while the first recorded answer stands", async () => {
  const { url, recorded } = await served(quizOf(2));
  await visit(url, async (page) => {
    await page.answer("wrong");
    await eventually(() => expect(recorded()?.questions[0].chosen).toBe("wrong"));
    await page.view.reload();
    expect(await page.shown("#bar, .place, .verdict")).toEqual(["0 / 2", "第 1 題，共 2 題，前端／the page"]);
    await page.answer("right");
    expect(await page.shown(".verdict")).toEqual(["你知道這件事"]);
    await eventually(async () => expect(await page.shown("[role=alert]")).toEqual(["第 1 題的答案沒有記錄下來。可以繼續作答。"]));
    expect(recorded().questions[0]).toMatchObject({ chosen: "wrong", correct: false });
  }, ["the server responded with a status of 409 (Conflict)"]);
});

test("the keyboard answers and moves, and a held Enter does not skip the explanation", async () => {
  await visit(await offline(quizOf(3)), async (page) => {
    await page.press("4");
    expect(await page.shown("#bar")).toEqual(["0 / 3"]);
    const second = (await page.shown(".option .text"))[1]!;
    await page.press("2");
    expect((await page.shown(".option"))[1]).toBe(`2 ${second} ${second === "right" ? "你選對了" : "你選的"}`);
    await page.press("Enter", true);
    expect(await page.shown("h1")).toEqual(["question 1"]);
    await page.press("Enter");
    expect(await page.shown("h1")).toEqual(["question 2"]);
    await page.press("j");
    expect(await page.shown("h1")).toEqual(["question 3"]);
    await page.press("k");
    await page.press("0");
    expect(await page.shown("h1, .verdict")).toEqual(["question 2", "現在你知道了"]);
  });
});
