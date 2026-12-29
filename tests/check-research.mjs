import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url)), script = path.join(here, "../scripts/research.mjs"), [dir] = process.argv.slice(2);
let failed = 0, count = 0;
const check = (name, body) => { try { body(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" ")}`); } };
const doc = (facts, sources) => `# 주제\n\n## 결론\n- 답\n\n## 확인한 사실\n${facts}\n\n## 추정\n- 짐작\n\n## 출처\n${sources}\n`;
function make() {
  const root = path.join(dir, `r${++count}`), folder = path.join(root, "projects/demo/research"); fs.mkdirSync(folder, { recursive: true });
  const raw = (input, env = {}) => { const e = { ...process.env, ...env }; if (!("AGENTS_GUARD" in env)) delete e.AGENTS_GUARD; const r = spawnSync("node", [script, root], { input, env: e, encoding: "utf8" }); return { code: r.status, err: r.stderr }; };
  const hook = (tool_name, tool_input, tool_response = {}, env) => raw(JSON.stringify({ hook_event_name: "PostToolUse", session_id: "S", cwd: root, tool_name, tool_input, tool_response }), env);
  const fetched = (url, code = 200) => hook("WebFetch", { url, prompt: "p" }, { code, result: "x" });
  const save = (text, file = "projects/demo/research/a.md", tool = "Write", env) => { const full = path.join(root, file); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, text); return hook(tool, { file_path: full }, {}, env); };
  const rows = () => { const f = path.join(root, ".runtime/sources.jsonl"); return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").map(l => JSON.parse(l).url) : []; };
  return { root, raw, hook, fetched, save, rows };
}
const passes = (r, what) => assert.deepEqual([r.code, r.err], [0, ""], `통과해야 함: ${what} -> ${r.err}`);
const flags = (r, what, hint) => { assert.equal(r.code, 2, `지적해야 함: ${what} -> ${r.err}`); assert.match(r.err, hint, what); };
const A = "https://example.com/a";

check("연 페이지는 통과, 열지 않은 페이지는 지적", () => {
  const t = make(), text = doc("- 사실 [1]", `- [1] 제목 - ${A}`);
  flags(t.save(text), "기록 없음", /연 기록이 없다/); passes(t.fetched(A), "기록"); passes(t.save(text), "열람 후"); passes(t.save(text.replaceAll("\n", "\r\n"), undefined, "Edit"), "CRLF와 Edit");
});
check("실패한 응답과 리다이렉트는 연 것이 아님", () => { const t = make(); for (const code of [301, 404, 500, undefined]) t.fetched(A, code ?? null); assert.deepEqual(t.rows(), []); });
const PANE = "Browser pane opened. This call started no server...";
const started = (navOk = true) => `{\n  "navOk": ${navOk}\n}\n${PANE}`;
check("브라우저로 연 페이지 기록", () => {
  const t = make(); t.hook("mcp__Claude_Browser__navigate", { url: "example.com/a" }, "navigated to https://example.com/a"); t.hook("mcp__claude-in-chrome__navigate", { url: "back" }, "Navigated to https://example.com/z");
  t.hook("mcp__Claude_Browser__preview_start", { name: "dev" }, started()); t.hook("mcp__Claude_Browser__navigate", { url: "file:///C:/x.html" }, "opened file:///C:/x.html");
  t.hook("mcp__Claude_Browser__browser_batch", { actions: [{ name: "navigate", input: { url: "https://example.com/b" } }, { name: "computer", input: { action: "screenshot" } }] }, [{ type: "text", text: "[navigate] navigated to https://example.com/b" }, { type: "text", text: "[computer] done" }]);
  assert.deepEqual(t.rows(), [A, "https://example.com/b"]);
});
check("주소 표기 차이는 같은 페이지", () => {
  const t = make(); t.fetched("http://www.Example.com/%EA%B0%80/"); t.fetched("https://ko.wikipedia.org/wiki/A_(B)"); t.fetched("https://example.com/s?id=1");
  passes(t.save(doc("- 가 [1]\n- 나 [2]", "- [1] 제목 - https://example.com/가#절.\n- [2] [제목](https://ko.wikipedia.org/wiki/A_(B))")), "표기 차이");
  flags(t.save(doc("- 가 [1]", "- [1] 제목 - https://example.com/s?id=2")), "쿼리가 다름", /연 기록이 없다/);
});
check("번호 대조", () => {
  const t = make(); t.fetched(A);
  flags(t.save(doc("- 가 [1]\n- 나 [2]", `- [1] 제목 - ${A}`)), "없는 번호", /\[2\]이 출처에 없다/);
  flags(t.save(doc("- 가 [1]", `- [1] 제목 - ${A}\n- [2] 제목 - ${A}`)), "안 쓴 출처", /\[2\]을 본문에서/);
  flags(t.save(doc("- 가 [1]", `- [1] 제목 - ${A}\n- [1] 다른 것 - ${A}`)), "겹친 번호", /겹친다/);
  flags(t.save(doc("- 가 [1]", `- 제목 - ${A}`)), "번호 없는 출처", /형식으로/);
});
check("확인한 사실에는 직접 확인한 출처가 필요", () => {
  const t = make(); t.fetched(A);
  flags(t.save(doc("- 가 [1]\n- 근거 없음", `- [1] 제목 - ${A}`)), "출처 없는 사실", /근거 없음/);
  flags(t.save(doc("- 가 [1]", "- [1] 제목 - https://example.com/z (미열람)")), "미열람만", /직접 확인한 출처가 없다/);
  passes(t.save(doc("- 가 [1]\n  이어지는 줄 [2]", `- [1] 제목 - https://example.com/z (미열람)\n- [2] 제목 - ${A}`)), "하나는 확인");
  passes(t.save(doc("- 가 [1]", "- [1] 사용자가 말함 (직접 진술)")), "주소 없는 출처");
});
check("구간 누락", () => { const t = make(); flags(t.save("# 메모\n"), "구간 없음", /확인한 사실[\s\S]*출처/); });
check("코드 안의 번호는 무시", () => { const t = make(); t.fetched(A); passes(t.save(doc("- 가 `a[0]` [1]\n\n```\nb[7]\n```", `- [1] 제목 - ${A}`)), "코드"); });
check("조사 문서가 아니면 무시", () => { const t = make(); for (const f of ["projects/demo/SPEC.md", "projects/demo/research/data.json", "research/a.md"]) passes(t.save("x", f), f); passes(t.save("x", undefined, "Write", { AGENTS_GUARD: "off" }), "끔"); });
check("잘못된 입력은 막지 않음", () => { const t = make(); assert.equal(t.raw("{").code, 1); });
check("직접 검사 명령", () => {
  const t = make(); t.save(doc("- 가 [1]", "- [1] 사용자가 말함 (직접 진술)"));
  const run = (...args) => spawnSync("node", [script, "check", ...args], { encoding: "utf8" }), file = path.join(t.root, "projects/demo/research/a.md");
  assert.match(run(file).stdout, /RESEARCH_OK/); fs.writeFileSync(file, "x"); assert.equal(run(file).status, 1); assert.equal(run().status, 1);
});
check("템플릿 구조", () => { const t = make(); t.fetched(A); passes(t.save(fs.readFileSync(path.join(here, "../templates/RESEARCH.template.md"), "utf8").replace("- URL", `- ${A}`)), "템플릿"); });
const one = `- [1] 제목 - ${A}`;
const opens = (...urls) => { const t = make(); for (const url of urls) t.fetched(url); return t; };

check("R1 감싼 주소도 검사", () => {
  const empty = make(), t = opens(A);
  for (const form of ["`U`", "**U**", "__U__", "[U]", "<U>", "[U](U)", "**[제목](U)**", "U."]) {
    const source = url => doc("- 가 [1]", `- [1] 제목 - ${form.replaceAll("U", url)}`);
    flags(empty.save(source("https://fake.example/x")), form, /연 기록이 없다: https:\/\/fake\.example\/x /);
    passes(t.save(source(A)), form);
  }
});
check("R1 점으로 끝나는 주소", () => {
  const url = "https://en.wikipedia.org/wiki/Apple_Inc.", t = opens(url);
  for (const form of [url, `${url}.`, `[문서](${url})`, `**${url}**`]) passes(t.save(doc("- 가 [1]", `- [1] 제목 - ${form}`)), form);
});
check("R2 주소 없는 출처는 표시 필요", () => {
  const t = opens(A);
  for (const source of ["- [1] 가격 - www.fake.example/price", "- [1] 어느 보도자료, 2026", "- [1] 책 (미열람)"]) flags(t.save(doc("- 가 [1]", `${source}\n- [2] 제목 - ${A}`)), source, /\[1\]에 http\(s\):\/\/ 주소가 없다/);
  for (const source of ["- [1] 설정 config.json (로컬 파일)", "- [1] 담당자 답변 (직접 진술)"]) passes(t.save(doc("- 가 [1]", source)), source);
  flags(t.save(doc("- 가 [1]", "- [1] 답변 - https://fake.example/x (직접 진술)")), "표시와 주소", /연 기록이 없다/);
});
check("R3 모든 내용에 출처", () => {
  const t = opens(A);
  for (const fact of ["1. 요금은 5천원", "요금은 5천원", "+ 요금은 5천원", "> 요금은 5천원", "| 항목 | 값 |\n|---|---|\n| 요금은 5천원 | x |", "- 가 [1]\n\n요금은 5천원", "- 가 [1]\n  - 요금은 5천원", "항목 | 값\n---|---\n요금은 5천원 | x"]) flags(t.save(doc(fact, one)), fact, /직접 확인한 출처가 없다: .*5천원/);
  passes(t.save(doc("### 요금\n\n1. 가 [1]\n2) 나 [1]\n\n문단이\n두 줄 [1]\n\n| 항목 | 값 |\n| :--- | ---: |\n| 요금 | 5천원 [1] |\n\n---\n\n- `npm i` [1]", one)), "제목 행, 구분선, 소제목");
});
check("R4 본문 링크도 대조", () => {
  const t = opens(A);
  for (const fact of ["- 가 [1] ([문서](https://fake.example/x))", "- 가 [1] `https://fake.example/x`", "- 가 [1] www.fake.example/x", "- 가 [1]\n\n```\nhttps://fake.example/x\n```"]) flags(t.save(doc(fact, one)), fact, /연 기록이 없는 링크/);
  passes(t.save(doc(`- 가 [1] ([문서](${A})) [www.example.com](${A})`, one)), "연 링크");
  passes(t.save(doc("- 가 [2]\n- 나 https://example.com/z [2]", `- [1] 제목 - https://example.com/z (미열람)\n- [2] 제목 - ${A}`).replace("- 답", "- 답 [1]")), "미열람 주소");
});
check("R5 오류 페이지와 묶음 실행", () => {
  const nav = "mcp__Claude_Browser__navigate", many = "mcp__Claude_Browser__browser_batch", text = value => ({ type: "text", text: value });
  const note = code => `Note: the page in this tab was served with HTTP status ${code}.`;
  const actions = { actions: ["b", "c"].map(name => ({ name: "navigate", input: { url: `https://example.com/${name}` } })) };
  const [b, c] = ["b", "c"].map(name => `https://example.com/${name}`), t = make();
  for (const response of [`opened\n${note(404)}`, [text(note(500))], { content: [text("ok"), text(note(403))] }]) t.hook(nav, { url: A }, response);
  t.hook(many, actions, [text(`[navigate] navigated to ${b}`), text(`[navigate] navigated to ${c}`), text(note(404))]);
  t.hook(many, actions, [text("[navigate] done"), text("[computer] done")]);
  t.hook(many, actions, "error");
  assert.deepEqual(t.rows(), []);
  for (const [response, expected] of [
    [[text(`[navigate] navigated to ${b}\n${note(404)}`), text(`[navigate] navigated to ${c}`)], [c]],
    [{ content: [text(`[navigate] navigated to ${b}`)] }, [b]],
    [[text(`[navigate] ${started()}`), text(`[navigate] navigated to ${c}`)], [b, c]],
  ]) { const fresh = make(); fresh.hook(many, actions, response); assert.deepEqual(fresh.rows(), expected); }
});
check("R6 묶은 번호", () => {
  const t = opens(A), sources = [1, 2, 3].map(n => `- [${n}] 제목 - ${A}`).join("\n");
  passes(t.save(doc("- 가 [1, 2]\n- 나 [3]", sources)), "[1, 2]"); passes(t.save(doc("- 가 [1-3]", sources)), "[1-3]");
  flags(t.save(doc("- 가 [1-4]", sources)), "범위 밖", /\[4\]이 출처에 없다/);
  passes(t.save(doc("- [2026] 발표 [1]", one)), "네 자리");
});
check("R7 깨진 기록과 검사 오류", () => {
  const t = opens(A), log = path.join(t.root, ".runtime/sources.jsonl");
  fs.appendFileSync(log, '{"url":\n{}\nnull\n'); passes(t.save(doc("- 가 [1]", one)), "깨진 줄");
  fs.rmSync(log); fs.mkdirSync(log); flags(t.save(doc("- 가 [1]", one)), "읽기 오류", /검사하지 못했다/);
  assert.equal(spawnSync("node", [script, "check", path.join(t.root, "none.md")], { encoding: "utf8" }).status, 2);
});
check("R8 구간 중복과 출처 항목", () => {
  const t = opens(A, "https://example.com/b"), good = doc("- 가 [1]", one);
  flags(t.save(`${good}\n## 확인한 사실\n- 나 [1]\n`), "사실 둘", /확인한 사실' 구간이 둘 이상/);
  flags(t.save(`${good}\n## 출처\n- [2] 제목 - ${A}\n`), "출처 둘", /출처' 구간이 둘 이상/);
  flags(t.save(doc("- 가 [1]", `${one} https://example.com/b`)), "주소 둘", /주소가 둘 이상/);
  flags(t.save(doc("- 가 [1]", `${one}\n  - [2] 제목 - https://fake.example/x`)), "들여쓴 항목", /\[2\]을 연 기록이 없다/);
  passes(t.save(doc("- 가 [1, 2]", `${one}\n  - [2] 제목 - https://example.com/b\n  - 발행: 어느 곳`)), "들여쓴 항목 통과");
  passes(t.save(good.replace("- 짐작", "```\n## 출처\n```")), "코드 안 제목");
});
check("조사 붙은 링크는 짝 없는 닫는 괄호에서 자름", () => {
  const B = "https://example.com/b", wiki = "https://ko.wikipedia.org/wiki/A_(B)", t = opens(A, B, wiki), empty = make();
  const forms = ["[문서](U)에 따르면", "(U)를 참고", "**[제목](U)**입니다", "[a](U)·[b](V)", "(U)·(V)", "[U]에서", "{U}를"];
  for (const form of forms) {
    const body = (u, v) => doc(`- 가 [1] ${form.replaceAll("U", u).replaceAll("V", v)}`, one);
    passes(t.save(body(A, B)), form);
    flags(empty.save(body("https://fake.example/x", B)), form, /연 기록이 없는 링크: https:\/\/fake\.example\/x /);
    if (form.includes("V")) flags(t.save(body(A, "https://fake.example/y")), form, /연 기록이 없는 링크: https:\/\/fake\.example\/y /);
  }
  passes(t.save(doc(`- 가 [1] (${wiki})를 참고`, one)), "짝이 맞는 괄호");
  flags(t.save(doc(`- 가 [1] (${wiki}_(C))를`, one)), "열지 않은 괄호 주소", /A_\(B\)_\(C\) /);
  for (const fact of [`- 가 [1] ${A}에서`, `- 가 [1] ${A}/하위`]) flags(t.save(doc(fact, one)), fact, /연 기록이 없는 링크: .*주소 뒤의 글은 띄어 쓴다/);
  flags(t.save(doc("- 가 [1]", `- [1] 제목 - ${A}에서`)), "출처의 조사", /\[1\]을 연 기록이 없다: .*주소 뒤의 글은 띄어 쓴다/);
});
check("성공 증거가 있을 때만 브라우저 기록", () => {
  const url = "https://example.com/", many = "mcp__Claude_Browser__browser_batch", text = value => ({ type: "text", text: value });
  const missing = "Browser pane opened, but https://example.com/ could not be found: its name does not resolve.";
  const gone = "- Note: the page in this tab was served with HTTP status 404.";
  const bad = [{}, "", "done", PANE, `opened file:///C:/x.html`, `{\n  "navOk": false\n}\n${missing}`, `${started()}\n${missing}`, `${started()}\n${gone}`, [text(started()), text(gone)], `navigated to ${url}\nHTTP status 503`];
  const good = [started(), [text(started())], { content: [text(`Navigated To ${url}`)] }, `opened ${url}`, "navigated to http://example.com/"];
  for (const [responses, expected] of [[bad, []], [good, [url]]]) for (const response of responses) {
    for (const tool of ["navigate", "preview_start"]) {
      const t = make(); t.hook(`mcp__Claude_Browser__${tool}`, { url }, response);
      assert.deepEqual(t.rows(), expected, `${tool} ${JSON.stringify(response)}`);
    }
    const value = typeof response === "string" ? response : (response.content ?? (Array.isArray(response) ? response : [])).map(block => block.text).join("\n");
    const t = make(); t.hook(many, { actions: [{ name: "navigate", input: { url } }] }, [text(`[navigate] ${value}`)]);
    assert.deepEqual(t.rows(), expected, `batch ${value}`);
  }
});
check("끊긴 묶음은 성공 문구의 주소만 기록", () => {
  const many = "mcp__Claude_Browser__browser_batch", text = value => ({ type: "text", text: value });
  const [b, c, d] = ["b", "c", "d"].map(name => `https://example.com/${name}`), actions = { actions: [b, c, d].map(url => ({ name: "navigate", input: { url } })) };
  for (const [response, expected] of [
    [[`[navigate] navigated to ${b}`, "[computer] failed"], [b]],
    [[`[navigate] navigated to ${b}`, `[navigate] {\n  "navOk": false\n}\nBrowser pane opened, but ${c} could not be found: its name does not resolve.`], [b]],
    [[`[navigate] opened ${c}`], [c]],
    [[`[navigate] navigated to ${b}\nHTTP status 404`, `[navigate] navigated to ${c}`], [c]],
    [["[navigate] done", `[navigate] navigated to https://example.com/other`], []],
  ]) { const t = make(); t.hook(many, actions, response.map(text)); assert.deepEqual(t.rows(), expected, response.join(" | ")); }
});
check("점이 없는 호스트는 대조하지 않고 출처로도 치지 않음", () => {
  const t = opens(A), local = "http://localhost:3000";
  for (const fact of [`- 가 [1] ${local}`, `- 가 [1] (${local}/x)를`, `- 가 [1] \`${local}.\``]) passes(t.save(doc(fact, one)), fact);
  flags(t.save(doc("- 가 [1]", one.replace(A, "http://127.0.0.1:3000"))), "점이 있는 주소", /연 기록이 없다/);
  for (const source of [`- [1] 화면 - ${local}`, `- [1] 화면 - ${local} (미열람)`]) flags(t.save(doc("- 가 [1]", source)), source, /\[1\]에 http\(s\):\/\/ 주소가 없다/);
  passes(t.save(doc("- 가 [1]", `- [1] 화면 - ${local} (직접 진술)`)), "표시 있음");
  passes(t.save(doc("- 가 [1]", one)), "점이 있는 출처");
});
check("콜론이 붙은 번호", () => {
  const t = opens(A);
  for (const fact of ["- 공식 문서 [1]: 요금은 5천원", "[1]: 요금은 5천원", "- [1]: 요금", `- 공식 문서 [1]: ${A}`]) passes(t.save(doc(fact, one)), fact);
  flags(t.save(doc("- 공식 문서 [2]: 요금은 5천원", one)), "없는 번호", /\[2\]이 출처에 없다/);
  passes(t.save(doc("- 가 [1]", one).replace("- 짐작", `[7]: ${A}`)), "참조 정의");
  flags(t.save(doc("- 가 [1]", `${one}\n- [2] 제목 - ${A}`).replace("- 짐작", `[2]: ${A}`)), "참조 정의는 사용이 아님", /\[2\]을 본문에서/);
  flags(t.save(doc(`[1]: ${A}`, one)), "참조 정의만 있는 사실", /직접 확인한 출처가 없다/);
});
console.log(failed ? `RESEARCH_FAILED ${failed}` : "RESEARCH_TESTS_OK");
process.exitCode = failed ? 1 : 0;
