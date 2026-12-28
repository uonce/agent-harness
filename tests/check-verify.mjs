import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts"), [dir] = process.argv.slice(2);
let failed = 0;
const check = (name, body) => { try { body(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" ")}`); } };
const step = (n, files, checks, kind = "execute") => `### [ ] ${n}. 스텝${n} (${kind})\n- 수정 허용 파일: ${files}\n${checks}\n\n`;
let count = 0;
function make(spec, config) {
  const root = path.join(dir, `r${++count}`), task = path.join(root, "projects/demo"), rt = path.join(root, ".runtime");
  fs.mkdirSync(task, { recursive: true }); if (config) fs.writeFileSync(path.join(root, "config.json"), JSON.stringify(config));
  const git = (...a) => execFileSync("git", ["-C", task, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" });
  git("init", "-q"); fs.writeFileSync(path.join(task, "old.js"), "내용이 충분히 긴 파일\n".repeat(5)); git("add", "."); git("commit", "-qm", "base");
  fs.writeFileSync(path.join(task, "SPEC.md"), `# SPEC\n\n## 스텝\n\n${spec}`);
  const run = (...args) => { const r = spawnSync("node", [path.join(scripts, "verify.mjs"), ...(args.length ? args : ["demo", "1"]), root], { encoding: "utf8" }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  const events = () => fs.existsSync(path.join(rt, "events.jsonl")) ? fs.readFileSync(path.join(rt, "events.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l)) : [];
  const data = () => { const w = {}; new Function("window", fs.readFileSync(path.join(rt, "status-data.js"), "utf8"))(w); return w; };
  return { root, task, rt, git, run, events, data, put: (f, text = "x") => { fs.mkdirSync(path.dirname(path.join(task, f)), { recursive: true }); fs.writeFileSync(path.join(task, f), text); } };
}
check("H 통과와 기록", () => {
  const t = make(step(1, "`a.js`", "- 완료 체크: `echo 안녕 && test -f projects/demo/a.js`\n- 완료 체크: `node -e \"process.exit(0)\"`")); t.put("a.js"); t.put("HANDOFF.md");
  const r = t.run(); assert.equal(r.code, 0, r.out + r.err); assert.match(r.out, /VERIFY_PASS/); assert.match(r.out, /안녕/);
  const [e, ...rest] = t.events(); assert.equal(rest.length, 0);
  assert.deepEqual([e.event, e.work, e.step, e.status, e.commands.map(c => c.code), e.outside, typeof e.ts, typeof e.commands[0].ms], ["Verify", "demo", 1, "pass", [0, 0], [], "number", "number"]);
  assert.ok(!("session" in e) && !("id" in e) && !("role" in e)); assert.deepEqual(t.data().AGENT_EVENTS.map(x => x.event), ["Verify"]);
});
check("H 실패해도 모두 실행, 마지막 15줄", () => {
  const t = make(step(1, "`a.js`", "- 완료 체크: `seq 100 140; exit 3`\n- 완료 체크: `echo second`")), r = t.run();
  assert.equal(r.code, 1); assert.match(r.out, /VERIFY_FAIL/); assert.match(r.out, /second/); assert.match(r.out, /^126\r?$/m); assert.doesNotMatch(r.out, /^125\r?$/m); assert.deepEqual([t.events()[0].status, t.events()[0].commands.map(c => c.code)], ["fail", [3, 0]]);
});
check("H 여러 줄 펜스", () => { const t = make(step(1, "`a.js`", "- 완료 체크: 아래 스크립트\n\n```bash\nX=1\n[[ $X == 1 ]] && echo FENCE_OK\n```")), r = t.run(); assert.equal(r.code, 0, r.out + r.err); assert.match(r.out, /FENCE_OK/); assert.equal(t.events()[0].commands.length, 1); });
check("P 중간 실패도 실패", () => {
  const t = make(step(1, "`a.js`", "- 완료 체크:\n\n```bash\nfalse\necho done\n```") + step(2, "`a.js`", "- 완료 체크: `false | cat`") + step(3, "`a.js`", "- 완료 체크: `echo x | cat`"));
  assert.deepEqual(["1", "2", "3"].map(n => t.run("demo", n).code), [1, 1, 0]);
});
check("Q 빈 완료 체크", () => { const t = make(step(1, "`a.js`", "- 완료 체크: `true`\n- 완료 체크:\n  - `false`")); const r = t.run(); assert.equal(r.code, 2, r.out + r.err); assert.equal(t.events().length, 0); });
check("H 시간 초과", () => { const t = make(step(1, "`a.js`", "- 완료 체크: `sleep 20`"), { timeouts_sec: { execute: 1 } }), at = Date.now(), r = t.run(); assert.equal(r.code, 1); assert.ok(Date.now() - at < 12000, `${Date.now() - at}ms`); assert.equal(t.events()[0].commands[0].code, null); });
check("I 범위 밖 파일", () => {
  const t = make(step(1, "`a.js`", "- 완료 체크: `true`") + step(2, "`lib/*.js`", "- 완료 체크: `true`")); t.put("a.js"); t.put("lib/b.js"); assert.equal(t.run().code, 0);
  t.put("새 폴더/한글.txt"); const r = t.run(); assert.equal(r.code, 1); assert.match(r.out, /한글\.txt/); assert.deepEqual(t.events().at(-1).outside, ["새 폴더/한글.txt"]);
});
check("I 이름 변경은 양쪽 확인", () => { const t = make(step(1, "`a.js`", "- 완료 체크: `true`")); t.git("mv", "old.js", "a.js"); assert.equal(t.run().code, 1); assert.deepEqual(t.events()[0].outside, ["old.js"]); });
check("J 형식 오류는 2", () => {
  const t = make(step(1, "`a.js`", "- 완료 체크: `true`가 통과") + step(2, "없음", "- 완료 체크: reviewer가 LGTM", "review") + step(3, "`a.js`", "- 완료 체크: `true`"));
  for (const args of [["demo", "1"], ["demo", "2"], ["demo", "8"], ["demo", "x"], ["nope", "1"], ["../demo", "3"]]) { const r = t.run(...args); assert.equal(r.code, 2, args.join(" ")); assert.equal(r.err.trim().split("\n").length, 1, r.err); }
  fs.rmSync(path.join(t.task, ".git"), { recursive: true, force: true }); assert.equal(t.run("demo", "3").code, 2); assert.equal(t.events().length, 0);
});
check("M 위임 표식과 rebuild 보존", () => {
  const rt = path.join(dir, "m"), base = path.join(dir, "mc"), script = path.join(scripts, "agent-status.mjs"); fs.mkdirSync(rt, { recursive: true });
  const env = { ...process.env, CLAUDE_CONFIG_DIR: base }, go = (args, input) => { const r = spawnSync("node", [script, ...args], { input, env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); };
  const hook = (event, x) => go(["claude", rt], JSON.stringify({ hook_event_name: event, session_id: "S", transcript_path: path.join(base, "none.jsonl"), ...x }));
  const log = () => fs.readFileSync(path.join(rt, "events.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  hook("PreToolUse", { tool_use_id: "t", tool_input: { description: "d", prompt: "앞\n[작업 demo / 스텝 2]\n뒤", subagent_type: "executor" } }); hook("SubagentStart", { agent_id: "w", agent_type: "executor" }); hook("SubagentStop", { agent_id: "w", agent_type: "executor" });
  hook("PreToolUse", { tool_use_id: "u", tool_input: { description: "d", prompt: "표식 없음", subagent_type: "reviewer" } });
  assert.deepEqual(log().filter(e => e.id === "t" || e.id === "w").map(e => [e.work, e.step]), [["demo", 2], ["demo", 2], ["demo", 2]]); assert.deepEqual([log().find(e => e.id === "u").work, log().find(e => e.id === "u").step], [null, null]);
  const verify = { ts: Date.now(), event: "Verify", work: "demo", step: 2, status: "pass", commands: [], outside: [] }; fs.appendFileSync(path.join(rt, "events.jsonl"), JSON.stringify(verify) + "\n");
  const n = log().length; go(["--publish", rt]); assert.equal(log().length, n);
  go(["--rebuild", rt]); go(["--rebuild", rt]); assert.deepEqual(log().filter(e => e.event === "Verify"), [verify]); assert.equal(log().find(e => e.id === "w" && e.event === "SubagentStop").step, 2);
  const w = {}; new Function("window", fs.readFileSync(path.join(rt, "status-data.js"), "utf8"))(w); assert.equal(w.AGENT_EVENTS.filter(e => e.event === "Verify").length, 1);
});
console.log(failed ? `VERIFY_FAILED ${failed}` : "VERIFY_OK");
process.exitCode = failed ? 1 : 0;
