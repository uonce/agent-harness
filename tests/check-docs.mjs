import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseSpec } from "../scripts/spec.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), read = f => fs.readFileSync(path.join(root, f), "utf8");
let failed = 0;
const check = (name, body) => { try { body(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message.split("\n").slice(0, 4).join(" ")}`); } };
const hooks = JSON.parse(read(".claude/settings.json")).hooks;
const guards = event => (hooks[event] ?? []).filter(g => g.hooks.some(h => h.args?.some(a => a.endsWith("/scripts/guard.mjs"))));
check("훅 등록", () => {
  assert.equal(guards("UserPromptSubmit").length, 1); assert.equal(guards("PreToolUse").length, 1);
  const names = guards("PreToolUse")[0].matcher.split("|"); for (const tool of ["Agent", "Task", "SendMessage", "Edit", "Write", "MultiEdit", "NotebookEdit", "Bash", "PowerShell"]) assert.ok(names.includes(tool), tool);
  for (const event of ["UserPromptSubmit", "PreToolUse"]) for (const h of guards(event)[0].hooks) assert.ok(!h.async, "비동기 훅은 막지 못함");
});
check("조사 훅 등록", () => {
  const group = hooks.PostToolUse.find(g => g.hooks.some(h => !h.async && h.args?.some(a => a.endsWith("/scripts/research.mjs")))), matcher = new RegExp(group.matcher);
  for (const tool of ["WebFetch", "Write", "Edit", "MultiEdit", "mcp__Claude_Browser__navigate", "mcp__Claude_Browser__browser_batch", "mcp__claude-in-chrome__navigate"]) assert.ok(matcher.test(tool), tool);
  for (const tool of ["Bash", "NotebookEdit", "WebSearch"]) assert.ok(!matcher.test(tool), tool);
});
check("기존 현황판 훅 유지", () => { for (const event of ["SessionStart", "PreToolUse", "SubagentStart", "SubagentStop", "SessionEnd"]) assert.ok(hooks[event].some(g => g.hooks.some(h => h.args?.some(a => a.endsWith("/scripts/agent-status.mjs")))), event); });
check("템플릿 형식", () => {
  const { steps, errors } = parseSpec(read("templates/SPEC.template.md")), of = kind => steps.find(step => step.kind === kind);
  assert.deepEqual([...errors, ...steps.flatMap(step => step.errors)], []); assert.ok(of("lead")); assert.deepEqual([of("execute").files.length, of("execute").commands.length], [1, 1]);
});
check("설계·코드·조사 스킬", () => {
  for (const name of ["archi", "code", "research"]) {
    const text = read(`skills/${name}/SKILL.md`), head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)[1];
    assert.match(head, new RegExp(`^name: ${name}\r?$`, "m")); assert.match(head, /^description: \S/m); assert.doesNotMatch(head, /disable-model-invocation/); assert.ok(text.trim().split("\n").length <= 40, `${name} 40줄 초과`);
  }
});
check("문서에 절차 반영", () => {
  assert.match(read("roles/LEAD.md"), /\[작업 <작업명> \/ 스텝 <번호>\]/); assert.match(read("roles/LEAD.md"), /`승인 <작업명>`/);
  for (const rule of ["`승인 취소 <작업명>`", "\"좋아\" 같은 답은 승인이 아니다"]) assert.ok(read("roles/LEAD.md").includes(rule), rule);
  for (const f of ["roles/LEAD.md", "roles/WORKER.md", ".claude/agents/executor.md"]) assert.match(read(f), /verify\.mjs/, f);
});
check("researcher 도구", () => {
  const tools = /^tools: (.+?)\r?$/m.exec(read(".claude/agents/researcher.md"))[1].split(/,\s*/);
  for (const tool of ["Bash", "PowerShell", "Agent", "Task"]) assert.ok(!tools.includes(tool), tool);
});
check("스킬 길이와 복명복창 호출", () => {
  for (const name of fs.readdirSync(path.join(root, "skills"))) assert.ok(read(`skills/${name}/SKILL.md`).trim().split("\n").length <= 40, `${name} 40줄 초과`);
  assert.doesNotMatch(read("skills/in-your-own-words/SKILL.md"), /disable-model-invocation/);
});
check("팀장 문서 분량", () => {
  const text = read("roles/LEAD.md").replaceAll("\r\n", "\n").trimEnd(), lines = text.split("\n").length, chars = [...text].length;
  assert.ok(lines <= 50 && chars <= 3500, `roles/LEAD.md가 ${lines}줄, ${chars}자다(제한 50줄, 3500자). 문서를 늘리지 말고 훅이나 테스트로 옮기거나 덜어낸다.`);
});
check("큰 일 기준과 평가 생략", () => {
  for (const rule of ["애매한 것은 큰 일", "로그인, 결제, 개인정보, 배포, 데이터 삭제", "`평가 생략 <작업명>`"]) assert.ok(read("roles/LEAD.md").includes(rule), rule);
});
check("reviewer 통과 절차", () => {
  for (const rule of ["node scripts/review.mjs start <작업명>", "node scripts/review.mjs pass <작업명> <값>", "파일을 모두 읽는다"]) assert.ok(read(".claude/agents/reviewer.md").includes(rule), rule);
});
check("없앤 장치가 문서에 없음", () => {
  const folders = [".", "roles", "templates", ".claude/agents", ...fs.readdirSync(path.join(root, "skills")).map(name => `skills/${name}`)];
  const files = folders.flatMap(folder => fs.readdirSync(path.join(root, folder)).filter(name => name.endsWith(".md") && name !== "CHANGELOG.md").map(name => `${folder}/${name}`));
  for (const file of files) assert.doesNotMatch(read(file), /lint\.mjs|변경 승인/, file);
});
check("커밋 규칙",() => assert.match(read("AGENTS.md"), /모든 커밋은 테스트가 완료된 다음에 한다\..*`--no-verify`.*금지/));
console.log(failed ? `DOCS_FAILED ${failed}` : "DOCS_OK");
process.exitCode = failed ? 1 : 0;
