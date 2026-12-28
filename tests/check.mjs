import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(root, "scripts/agent-status.mjs"), [part, dir] = process.argv.slice(2);
let failed = 0;
const check = async (name, body) => { try { await body(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" ")}`); } };
const slug = root.replace(/[^a-zA-Z0-9]/g, "-");
function make(name) {
  const base = path.join(dir, name), rt = path.join(base, "rt"), tr = path.join(base, "projects", slug), sub = path.join(tr, "S", "subagents"), lead = path.join(tr, "S.jsonl");
  fs.rmSync(base, { recursive: true, force: true }); fs.mkdirSync(sub, { recursive: true });
  const env = { ...process.env, CLAUDE_CONFIG_DIR: base };
  const input = (event, x) => JSON.stringify({ hook_event_name: event, session_id: "S", transcript_path: lead, ...x });
  const hook = (event, x = {}) => { const r = spawnSync("node", [script, "claude", rt], { input: input(event, x), env, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); };
  const later = (event, x) => new Promise(ok => { const p = spawn("node", [script, "claude", rt], { env, stdio: ["pipe", "ignore", "ignore"] }); p.on("exit", ok); p.stdin.end(input(event, x)); });
  const rebuild = () => spawnSync("node", [script, "--rebuild", rt], { env, encoding: "utf8" });
  const log = () => fs.readFileSync(path.join(rt, "events.jsonl"), "utf8").trim().split("\n").map(l => JSON.parse(l));
  const seed = rows => { fs.mkdirSync(rt, { recursive: true }); fs.writeFileSync(path.join(rt, "events.jsonl"), rows.map(r => JSON.stringify(r) + "\n").join("")); };
  const data = () => { const w = {}; new Function("window", fs.readFileSync(path.join(rt, "status-data.js"), "utf8"))(w); return w; };
  return { rt, sub, lead, env, hook, later, rebuild, log, seed, data, stop: id => log().findLast(e => e.id === id && e.event === "SubagentStop") };
}
const row = (id, n, content = [{ type: "text", text: "t" }]) => JSON.stringify({ type: "assistant", timestamp: "2026-01-01T00:00:00Z", message: { id, model: "m", usage: { input_tokens: n, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, content } }) + "\n";
const user = content => JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n";
const handback = message => [{ type: "tool_use", name: "SubagentHandback", input: { message } }];
const W = { agent_id: "w", agent_type: "executor" };

if (part === "collect") {
  await check("A 훅 오류는 종료 코드 0, stdout 없음", () => {
    const t = make("A"), blocked = path.join(dir, "A", "file"); fs.writeFileSync(blocked, "x");
    for (const [args, input] of [[["claude", t.rt], "not json"], [["claude", t.rt], ""], [["claude", t.rt], "null"], [["claude", path.join(blocked, "rt")], '{"hook_event_name":"PreToolUse","session_id":"S","tool_use_id":"x","tool_input":{}}']]) {
      const r = spawnSync("node", [script, ...args], { input, encoding: "utf8" });
      assert.deepEqual([r.status, r.stdout], [0, ""], `input=${input} stderr=${r.stderr}`); assert.ok(r.stderr.trim().split("\n").length === 1 && r.stderr.length > 1, "stderr 한 줄");
    }
    assert.equal(t.rebuild().status, 1);
  });
  await check("B 중단 워커 토큰", () => {
    const t = make("B"); fs.writeFileSync(t.lead, row("L", 10)); t.hook("SessionStart");
    fs.writeFileSync(path.join(t.sub, "agent-w.jsonl"), row("w", 500, [])); t.hook("SubagentStart", W); t.hook("SessionEnd");
    assert.equal(t.data().AGENT_META.totals.input_tokens, 510);
    const s = t.stop("w"); assert.deepEqual([s.status, s.note, s.role, s.parent_id, s.duration_ms > 0], ["stopped", "세션이 먼저 종료됨", "executor", "S", true]);
    const n = t.log().length; assert.equal(t.rebuild().status, 0); assert.equal(t.rebuild().status, 0); assert.equal(t.log().length, n); assert.equal(t.stop("w").status, "stopped");
  });
  await check("B 과거 기록 보충", () => {
    const t = make("B2"); fs.writeFileSync(t.lead, row("L", 10)); fs.writeFileSync(path.join(t.sub, "agent-w.jsonl"), row("w", 500));
    t.seed([{ ts: 1000, event: "SubagentStart", source: "claude", session: "S", id: "w", agent: "executor", status: "", note: "" }, { ts: 5000, event: "SessionEnd", source: "claude", session: "S", id: "", agent: "", status: "", note: "" }]);
    assert.equal(t.rebuild().status, 0); assert.equal(t.rebuild().status, 0);
    assert.deepEqual([t.log().filter(e => e.event === "SubagentStop").length, t.stop("w").status, t.stop("w").duration_ms, t.data().AGENT_META.totals.input_tokens], [1, "stopped", 4000, 510]);
  });
  await check("C 늦게 도착한 옛 토큰", () => {
    const t = make("C"); fs.writeFileSync(t.lead, row("a", 100) + row("b", 100)); t.hook("SubagentStop", { agent_id: "x", agent_type: "executor" });
    fs.writeFileSync(t.lead, row("a", 100)); t.hook("SubagentStop", W);
    assert.equal(t.data().AGENT_META.totals.input_tokens, 200);
    assert.deepEqual(t.data().AGENT_EVENTS.filter(e => e.event === "LeadUsage").map(e => e.tokens.input_tokens), [200]);
  });
  await check("D 작업 연결", () => {
    const call = (t, id, description) => t.hook("PreToolUse", { tool_use_id: id, tool_input: { description, subagent_type: "executor" } });
    const one = make("D1"); call(one, "a", "유일한 작업"); one.hook("SubagentStart", W); one.hook("SubagentStop", W); assert.equal(one.stop("w").task, "유일한 작업");
    const two = make("D2"); call(two, "denied", "거부된 작업"); call(two, "real", "실제 작업"); two.hook("SubagentStart", W); two.hook("SubagentStop", W); assert.equal(two.stop("w").task, null);
    fs.writeFileSync(path.join(two.sub, "agent-w.meta.json"), '{"toolUseId":"real"}'); two.hook("SubagentStop", W); assert.equal(two.stop("w").task, "실제 작업");
  });
  await check("E 실패 보고 우선", () => {
    const t = make("E"), f = path.join(t.sub, "agent-w.jsonl"), done = user([{ type: "tool_result", tool_use_id: "h", content: "ok" }]);
    fs.writeFileSync(f, user("지시") + row("a", 1, handback("step: 1\nresult: fail")) + done); t.hook("SubagentStop", { ...W, last_assistant_message: "보고했습니다." });
    assert.deepEqual([t.stop("w").status, t.stop("w").note], ["fail", "step: 1\nresult: fail"]);
    fs.appendFileSync(f, user("다시 해 줘") + row("b", 1, [{ type: "text", text: "result: pass" }])); t.hook("SubagentStop", { ...W, last_assistant_message: "result: pass" });
    assert.deepEqual([t.stop("w").status, t.stop("w").note], ["done", "result: pass"]);
  });
  await check("F rebuild 중 유실·중복 없음", async () => {
    const t = make("F"); fs.writeFileSync(t.lead, row("L", 1)); t.seed(Array.from({ length: 300 }, (_, i) => ({ ts: 1000 + i, event: "SubagentStart", session: "S", id: `old${i}`, parent_id: "S", phase: "execute", role: "executor", tool: "claude", status: "running", note: "" })));
    const jobs = Array.from({ length: 40 }, (_, i) => new Promise(ok => setTimeout(() => ok(t.later("SubagentStart", { agent_id: `new${i}`, agent_type: "executor" })), i * 25)));
    for (let i = 0; i < 6; i++) { await new Promise(ok => setTimeout(ok, 60)); await new Promise((ok, no) => spawn("node", [script, "--rebuild", t.rt], { env: t.env, stdio: "ignore" }).on("exit", c => c ? no(new Error(`rebuild exit ${c}`)) : ok())); }
    await Promise.all(jobs);
    const ids = t.log().filter(e => e.event === "SubagentStart").map(e => e.id);
    assert.deepEqual([ids.length, new Set(ids).size], [340, 340]); assert.deepEqual(fs.readdirSync(t.rt).filter(f => f.endsWith(".tmp")), []);
  });
  await check("F 순서가 섞인 기록", () => {
    const t = make("F2"); t.seed([{ ts: 9000, event: "SubagentStop", session: "S", id: "w", parent_id: "S", phase: "execute", role: "executor", tool: "claude", status: "done", duration_ms: 1, tokens: null, note: "" }, { ts: Date.now() - 2000, event: "SubagentStart", session: "S", id: "v", parent_id: "S", phase: "execute", role: "executor", tool: "claude", status: "running", note: "" }, { ts: 100, event: "SubagentStart", session: "S", id: "v", parent_id: "S", phase: "execute", role: "executor", tool: "claude", status: "running", note: "" }]);
    t.hook("SubagentStop", { agent_id: "v", agent_type: "executor" }); assert.ok(t.stop("v").duration_ms < 60000, `${t.stop("v").duration_ms}`);
  });
  await check("G 재개한 세션의 소요 시간", () => {
    const now = Date.now(), at = (ago, event) => ({ ts: now - ago * 60000, event, session: "S", id: "S", parent_id: null, phase: "plan", role: "lead", tool: "claude", status: "running", note: "" });
    const t = make("G"); fs.writeFileSync(t.lead, row("L", 1)); t.seed([at(600, "SessionStart"), at(590, "SessionEnd"), at(5, "SessionStart"), at(2, "SessionStart")]); t.hook("SessionEnd");
    const d = t.log().at(-1).duration_ms / 60000; assert.ok(d > 4.9 && d < 6, `${d}분`);
  });
} else if (part === "ui") {
  const js = fs.readFileSync(path.join(root, "scripts/status.template.html"), "utf8").match(/<script>\n([\s\S]*?)<\/script>/)[1].split("for (const name of TABS) $(`tab-")[0];
  const ui = new Function("document", "window", `${js}; return { collect, arrange, spent };`)({}, {});
  const ev = (ts, event, id, phase = "execute", extra = {}) => ({ ts, event, session: "S", id, parent_id: "S", phase, role: phase === "review" ? "reviewer" : "executor", tool: "claude", status: event === "SubagentStop" ? "done" : "running", duration_ms: null, tokens: null, note: "", ...extra });
  const lead = (ts, event, extra = {}) => ({ ts, event, session: "S", id: "S", parent_id: null, phase: "plan", role: "lead", tool: "claude", status: "running", duration_ms: null, tokens: null, note: "", ...extra });
  const run = (a, b, id, phase) => [ev(a, "SubagentStart", id, phase), ev(b, "SubagentStop", id, phase, { duration_ms: b - a })];
  const links = events => ui.arrange(ui.collect(events)).edges.filter(e => e.to.phase === "review").map(e => `${e.from.tag}>${e.to.tag}`).sort().join(" ");
  const node = (events, id) => ui.collect(events).find(n => n.id === id), tokens = n => ({ input_tokens: n, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  await check("H 순차 리뷰", () => assert.equal(links([...run(1, 2, "a"), ...run(3, 4, "b"), ...run(5, 6, "r1", "review"), ...run(7, 8, "c"), ...run(9, 10, "r2", "review")]), "W1>R1 W2>R1 W3>R2"));
  await check("H 병렬 리뷰", () => assert.equal(links([...run(1, 2, "a"), ev(3, "SubagentStart", "r1", "review"), ev(4, "SubagentStart", "r2", "review")]), "W1>R1 W1>R2"));
  await check("H 리뷰 후 워커 재개", () => assert.equal(links([...run(1, 2, "a"), ...run(3, 4, "r1", "review"), ...run(5, 6, "a"), ...run(7, 8, "r2", "review")]), "W1>R1 W1>R2"));
  await check("H 리뷰 대상 없음", () => assert.equal(links(run(3, 4, "r1", "review")), "L1>R1"));
  await check("I 소요 미상", () => { assert.equal(ui.spent(node([ev(9, "SubagentStop", "a")], "a")), null); assert.equal(ui.spent(node([ev(1000, "SubagentStart", "a"), ev(5000, "SubagentStop", "a")], "a")), 4000); });
  await check("I 중복 종료·재개 합산", () => { assert.equal(ui.spent(node([...run(1000, 5000, "a"), ev(9000, "SubagentStop", "a")], "a")), 4000); assert.equal(ui.spent(node([...run(1000, 5000, "a"), ...run(9000, 10000, "a")], "a")), 5000); });
  await check("J 팀장 구간 합산", () => assert.equal(ui.spent(node([lead(0, "SessionStart"), lead(500, "SessionStart"), lead(1000, "SessionEnd", { duration_ms: 1000 }), lead(90000, "SessionStart"), lead(92000, "SessionEnd", { duration_ms: 2000 })], "S")), 3000));
  await check("J 시작 기록 없는 세션", () => assert.equal(ui.spent(node([lead(90000, "SessionEnd", { duration_ms: 7000 })], "S")), 7000));
  await check("K 큰 토큰 유지", () => assert.equal(node([lead(1, "LeadUsage", { tokens: tokens(200) }), lead(2, "LeadUsage", { tokens: tokens(100) })], "S").tokens.input_tokens, 200));
  await check("중단 상태 표시", () => assert.equal(node([ev(1, "SubagentStart", "a"), ev(5, "SubagentStop", "a", "execute", { status: "stopped", duration_ms: 4 }), lead(5, "SessionEnd")], "a").status, "stopped"));
  const work = (n, extra = {}) => ({ work: "demo", step: n, ...extra }), verify = (ts, n, status) => ({ ts, event: "Verify", work: "demo", step: n, status, commands: [{ command: "x", code: 0, ms: 1 }], outside: [] });
  const tried = (a, b, id, n, phase) => run(a, b, id, phase).map(e => ({ ...e, ...work(n) })), result = (events, id) => node(events, id).verify?.status ?? null;
  await check("N 검증 연결", () => { const list = [...tried(1, 2, "a", 1), ...tried(3, 4, "b", 2), verify(5, 1, "pass"), verify(6, 2, "fail"), verify(7, 9, "pass")]; assert.deepEqual([result(list, "a"), result(list, "b"), ui.collect(list).length], ["pass", "fail", 3]); });
  await check("N 재시도는 최근 워커에", () => { const list = [...tried(1, 2, "a", 1), verify(3, 1, "fail"), ...tried(4, 5, "b", 1), verify(6, 1, "pass")]; assert.deepEqual([result(list, "a"), result(list, "b")], ["fail", "pass"]); });
  await check("N 재개하면 다시 검증", () => { const list = [...tried(1, 2, "a", 1), verify(3, 1, "pass"), ...tried(4, 5, "a", 1)]; assert.equal(result(list, "a"), null); assert.equal(result([...list, verify(6, 1, "fail")], "a"), "fail"); });
  await check("N 재개한 옛 워커가 최근", () => { const list = [...tried(1, 2, "a", 1), ...tried(3, 4, "b", 1), ...tried(5, 6, "a", 1), verify(7, 1, "pass")]; assert.deepEqual([result(list, "a"), result(list, "b")], ["pass", null]); });
  await check("N 리뷰와 앞선 결과 제외", () => { const list = [verify(1, 1, "pass"), ...tried(2, 3, "a", 1), ...tried(4, 5, "r", 1, "review"), verify(6, 1, "fail")]; assert.deepEqual([result(list, "a"), result(list, "r")], ["fail", null]); assert.equal(ui.collect([verify(1, 1, "pass")]).length, 0); });
} else throw new Error("사용법: node check.mjs collect|ui <임시폴더>");
console.log(failed ? `${part.toUpperCase()}_FAILED ${failed}` : `${part.toUpperCase()}_OK`);
process.exitCode = failed ? 1 : 0;
