import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts"), [script, guardScript] = ["lint.mjs", "guard.mjs"].map(name => path.join(scripts, name));
const [dir, only = "EFGHIJKL"] = process.argv.slice(2);
let failed = 0, count = 0;
const check = (name, body) => {
  if (!only.includes(name[0])) return;
  try { body(); console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" ")}`); }
};

fs.mkdirSync(dir, { recursive: true });
const config = path.join(dir, "gitconfig");
fs.writeFileSync(config, "[user]\n\tname = t\n\temail = t@t\n[core]\n\tautocrlf = false\n");
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key) && key !== "AGENTS_GUARD"));
Object.assign(clean, { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1", HOME: dir, XDG_CONFIG_HOME: dir });

const git = (cwd, ...args) => {
  const r = spawnSync("git", ["-C", cwd, ...args], { env: clean, encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
};
const put = (base, file, text) => {
  fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true });
  fs.writeFileSync(path.join(base, file), text);
};
const commit = base => { git(base, "add", "-A"); git(base, "commit", "-qm", "c"); };
const specOf = files => `# SPEC

## 스텝

### [ ] 1. 구현 (execute)
- 수정 허용 파일: ${files.map(file => `\`${file}\``).join(", ")}
- 완료 체크: \`node -e 0\`

### [ ] 2. 리뷰 (review)
- 수정 허용 파일: \`scripts/d.js\`
`;
const SPEC = specOf(["scripts/a.js", "scripts/new-*.js"]);
const DEMO = specOf(["src/a.js"]);
const NAMES = ["a", "b", "c", "d"].map(name => `scripts/${name}.js`);
const ALLOWED = { harness: ["scripts/a.js", "scripts/new-*.js"], demo: ["src/a.js"] };

const template = path.join(dir, "template"), demoTemplate = path.join(template, "projects/demo");
put(template, ".gitignore", "projects/\nme/\n.runtime/\n");
for (const name of NAMES) put(template, name, `${name}\nsecond\n`);
put(template, "문서/한글 파일.md", "처음\n");
put(demoTemplate, "src/a.js", "demo\n");
put(demoTemplate, "SPEC.md", DEMO);
put(template, "projects/harness/SPEC.md", SPEC);
put(template, "projects/plain/note.txt", "x\n");
for (const base of [template, demoTemplate]) { git(base, "init", "-q", "--template="); commit(base); }

function make() {
  const root = path.join(dir, `r${++count}`), rt = path.join(root, ".runtime");
  fs.cpSync(template, root, { recursive: true });
  const write = (file, text = "changed\n") => put(root, file, text);
  const read = file => fs.readFileSync(path.join(root, file), "utf8");
  const remove = file => fs.rmSync(path.join(root, file));
  const run = (input, env = {}) => {
    const r = spawnSync("node", [script, root], { input, env: { ...clean, ...env }, encoding: "utf8" });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const hook = (event, x = {}, env) => run(JSON.stringify({ hook_event_name: event, session_id: "S", ...x }), env);
  const prompt = (text = "작업해", x) => hook("UserPromptSubmit", { prompt: text, ...x });
  const stop = x => hook("Stop", { stop_hook_active: false, ...x });
  const pre = (id = "t1", x) => hook("PreToolUse", { tool_name: "Bash", tool_use_id: id, ...x });
  const post = (id = "t1", x, event = "PostToolUse") => hook(event, { tool_name: "Bash", tool_use_id: id, ...x });
  const shell = (change, x) => { assert.equal(pre("t1", x).code, 0); change(); return post("t1", x); };
  const log = (name, record) => { fs.mkdirSync(rt, { recursive: true }); fs.appendFileSync(path.join(rt, name), `${JSON.stringify(record)}\n`); };
  const dispatch = (task = "harness", x = {}) => log("dispatches.jsonl", { ts: Date.now(), session: "S", task, step: 1, files: ALLOWED[task], ...x });
  const agent = (event, role = "executor", ts = Date.now(), session = "S") => log("events.jsonl", { ts, event, session, id: `${session}-${role}`, role });
  const guard = (event, x) => {
    const r = spawnSync("node", [guardScript, root], { input: JSON.stringify({ hook_event_name: event, session_id: "S", cwd: root, ...x }), env: clean, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  };
  const approve = () => guard("UserPromptSubmit", { prompt: "승인 harness" });
  const delegate = () => guard("PreToolUse", { tool_name: "Agent", tool_use_id: "d1", tool_input: { prompt: "[작업 harness / 스텝 1]", subagent_type: "executor" } });
  const state = () => fs.existsSync(path.join(rt, "lint")) ? fs.readdirSync(path.join(rt, "lint")).sort() : [];
  return { root, write, read, remove, run, hook, prompt, stop, pre, post, shell, log, dispatch, agent, approve, delegate, state };
}

const passes = (r, what = "") => assert.equal(r.code, 0, `${what} 통과해야 함: ${r.code} ${r.err}${r.out}`);
const silent = r => { passes(r); assert.equal(r.err, ""); };
const caught = (r, ...wanted) => {
  assert.equal(r.code, 2, `잡아야 함: ${r.code} ${r.err}${r.out}`);
  for (const text of wanted) assert.ok(r.err.includes(text), `'${text}' 없음: ${r.err}`);
};
const lacks = (r, ...unwanted) => { for (const text of unwanted) assert.ok(!r.err.includes(text), `'${text}' 있으면 안 됨: ${r.err}`); };

check("E 커밋만 한 것은 세지 않는다", () => {
  const t = make();
  t.write("scripts/a.js");
  t.write("scripts/untracked.js");
  silent(t.shell(() => commit(t.root)));
});

check("E 처음 내용이나 HEAD 내용으로 되돌리면 세지 않는다", () => {
  const t = make();
  t.write("scripts/a.js", "dirty\n");
  silent(t.shell(() => { t.write("scripts/a.js", "other\n"); t.write("scripts/a.js", "dirty\n"); }));
  silent(t.shell(() => t.write("scripts/a.js", "scripts/a.js\nsecond\n")));
  silent(t.shell(() => { t.write("scripts/b.js"); git(t.root, "checkout", "--", "scripts/b.js"); }));
});

check("E 줄바꿈만 바뀌면 세지 않는다", () => {
  const t = make();
  t.write("scripts/new-x.js", "one\ntwo\n");
  silent(t.shell(() => {
    t.write("scripts/a.js", "scripts/a.js\r\nsecond\r\n");
    t.write("scripts/new-x.js", "one\r\ntwo\r\n");
  }));
});

check("E 고치고 바로 커밋한 것, 삭제, 새 파일, 한글 경로를 센다", () => {
  const t = make();
  caught(t.shell(() => { t.write("scripts/a.js"); commit(t.root); }), "scripts/a.js");
  caught(t.shell(() => t.remove("scripts/b.js")), "scripts/b.js");
  caught(t.shell(() => { t.remove("scripts/c.js"); commit(t.root); }), "scripts/c.js");
  caught(t.shell(() => t.write("새 폴더/새 문서.md")), "새 폴더/새 문서.md");
  caught(t.shell(() => { t.write("문서/한글 파일.md"); commit(t.root); }), "문서/한글 파일.md");
});

check("E 자체 저장소가 있는 작업만 따로 보고 팀장 파일은 세지 않는다", () => {
  const t = make();
  silent(t.shell(() => {
    t.write("projects/demo/SPEC.md");
    t.write("projects/demo/HANDOFF.md");
    t.write("projects/demo/SPEC.2026.md");
    t.write("me/style.md");
    t.write("projects/plain/note.txt");
  }));
  const r = t.shell(() => t.write("projects/demo/src/a.js"));
  caught(r, "projects/demo/src/a.js");
  caught(t.shell(() => { t.write("projects/demo/src/b.js"); commit(path.join(t.root, "projects/demo")); }), "projects/demo/src/b.js");
});

check("F 직전 상태가 없으면 검사하지 않고 직후에 지운다", () => {
  const t = make();
  t.write("scripts/a.js");
  silent(t.post("none"));
  passes(t.pre("t1"));
  assert.deepEqual(t.state(), ["shell-S-t1.json"]);
  silent(t.post("t1"));
  assert.deepEqual(t.state(), []);
});

check("F PowerShell과 실패한 셸도 잡고 겹친 호출은 id로 짝짓는다", () => {
  const t = make();
  passes(t.pre("p1", { tool_name: "PowerShell" }));
  t.write("scripts/a.js");
  passes(t.pre("p2"));
  t.write("scripts/b.js");
  const second = t.post("p2", {}, "PostToolUseFailure");
  caught(second, "scripts/b.js", "팀장이 셸로 결과물을 고쳤다", "되돌릴지 워커에게 맡길지");
  lacks(second, "scripts/a.js");
  caught(t.post("p1", { tool_name: "PowerShell" }), "scripts/a.js", "scripts/b.js");
});

const DEMO_A = "projects/demo/src/a.js";
const tracked = t => {
  const transcript = path.join(dir, `tr${count}.jsonl`), halted = [];
  const halt = (ts, id = "S-executor", type = "local_agent") => {
    halted.push({ type: "user", timestamp: new Date(ts).toISOString(), toolUseResult: { message: `Successfully stopped task: ${id}`, task_id: id, task_type: type } });
    fs.writeFileSync(transcript, halted.map(row => `${JSON.stringify(row)}\n`).join(""));
  };
  const meta = toolUseId => put(dir, `tr${count}/subagents/agent-S-executor.meta.json`, JSON.stringify({ toolUseId }));
  const shell = change => t.shell(change, { transcript_path: transcript });
  return { halt, meta, shell };
};

check("F 서브에이전트는 건너뛰고 executor가 아닌 워커는 영향이 없다", () => {
  const t = make();
  silent(t.shell(() => t.write("scripts/a.js"), { agent_id: "w1" }));
  t.dispatch();
  t.agent("SubagentStart", "reviewer");
  caught(t.shell(() => t.write("scripts/new-x.js")), "scripts/new-x.js");
});

check("F Z1 executor가 도는 중에도 맡긴 파일만 빼고 잡는다", () => {
  const t = make();
  t.dispatch();
  t.agent("SubagentStart");
  t.write("scripts/c.js", "worker\n");
  const r = t.shell(() => {
    for (const name of ["scripts/a.js", "scripts/new-x.js", "scripts/b.js", DEMO_A, "projects/harness/HANDOFF.md"]) t.write(name);
  });
  caught(r, `고쳤다: ${DEMO_A}, scripts/b.js.`);
  lacks(r, "scripts/a.js", "scripts/new-x.js", "scripts/c.js");
  t.agent("SubagentStop", "executor", Date.now() - 1000);
  caught(t.shell(() => t.write("scripts/a.js", "lead\n")), "scripts/a.js");
});

check("F Z1 셸이 도는 동안 돈 executor에게도 맡긴 파일만 뺀다", () => {
  const t = make();
  t.dispatch();
  const r = t.shell(() => {
    t.agent("SubagentStart");
    t.write("scripts/a.js");
    t.write("scripts/b.js");
    t.agent("SubagentStop");
  });
  caught(r, "scripts/b.js");
  lacks(r, "scripts/a.js");
});

check("F Z1 맡긴 기록이 없는 executor와 다른 세션의 기록은 아무것도 빼지 않는다", () => {
  const t = make();
  t.dispatch("harness", { session: "T" });
  t.agent("SubagentStart");
  caught(t.shell(() => t.write("scripts/a.js")), "scripts/a.js");
});

check("F Z1 워커와 이어지면 그 위임만, 아니면 세션의 위임 전체를 뺀다", () => {
  const t = make(), x = tracked(t);
  t.dispatch("harness", { tool_use_id: "d1" });
  t.dispatch("demo", { tool_use_id: "d2" });
  t.agent("SubagentStart");
  const both = value => () => { t.write("scripts/a.js", value); t.write(DEMO_A, value); };
  silent(x.shell(both("one\n")));
  x.meta("unknown");
  silent(x.shell(both("two\n")));
  x.meta("d2");
  const r = x.shell(both("three\n"));
  caught(r, "scripts/a.js");
  lacks(r, DEMO_A);
});

check("F Z1 TaskStop으로 멈춘 executor는 끝난 것으로 본다", () => {
  const t = make(), x = tracked(t);
  t.dispatch();
  t.agent("SubagentStart", "executor", Date.now() - 3000);
  x.halt(Date.now() - 2000, "S-other");
  x.halt(Date.now() - 2000, "S-executor", "local_bash");
  silent(x.shell(() => t.write("scripts/a.js", "one\n")));
  x.halt(Date.now() - 2000);
  caught(x.shell(() => t.write("scripts/a.js", "two\n")), "scripts/a.js");
  t.agent("SubagentStart", "executor", Date.now() - 1000);
  silent(x.shell(() => t.write("scripts/a.js", "three\n")));
  const r = x.shell(() => { x.halt(Date.now()); t.write("scripts/a.js", "four\n"); t.write("scripts/b.js"); });
  caught(r, "scripts/b.js");
  lacks(r, "scripts/a.js");
});

check("F 다른 세션에 남은 executor 기록은 셸 검사를 끄지 않는다", () => {
  const t = make();
  t.agent("SubagentStart", "executor", Date.now(), "T");
  caught(t.shell(() => { t.agent("SubagentStart", "executor", Date.now(), "U"); t.write("scripts/a.js"); }), "scripts/a.js");
});

check("F researcher가 도는 동안에만 research/를 세지 않는다", () => {
  const t = make();
  const doc = name => `projects/demo/research/${name}.md`;
  caught(t.shell(() => t.write(doc("a"))), doc("a"));
  t.agent("SubagentStart", "researcher", Date.now(), "T");
  caught(t.shell(() => t.write(doc("b"))), doc("b"));
  t.agent("SubagentStart", "researcher");
  silent(t.shell(() => t.write(doc("c"))));
  const r = t.shell(() => { t.write(doc("d")); t.write("projects/demo/src/a.js"); });
  caught(r, "projects/demo/src/a.js");
  lacks(r, "research/");
  t.agent("SubagentStop", "researcher", Date.now() - 1000);
  caught(t.shell(() => t.write(doc("e"))), doc("e"));
  silent(t.shell(() => {
    t.agent("SubagentStart", "researcher");
    t.write(doc("f"));
    t.agent("SubagentStop", "researcher");
  }));
});

check("G 위임해 고친 것은 통과하고 기준점을 지운다", () => {
  const t = make();
  passes(t.prompt());
  assert.deepEqual(t.state(), ["base-S.json"]);
  t.dispatch();
  t.dispatch("demo");
  t.write("scripts/a.js");
  t.write("scripts/new-y.js");
  t.write("projects/demo/src/a.js");
  t.write("projects/harness/HANDOFF.md");
  silent(t.stop());
  assert.deepEqual(t.state(), []);
});

check("G 맡긴 파일이 아니면 잡는다", () => {
  const t = make();
  t.prompt();
  t.dispatch();
  t.write("scripts/a.js");
  t.write("scripts/d.js");
  t.write("projects/demo/src/a.js");
  const r = t.stop();
  caught(r, "이 세션에서 승인받아 맡긴 파일이 아님: projects/demo/src/a.js, scripts/d.js", "승인받을지 되돌릴지");
  lacks(r, "scripts/a.js");
});

check("G 명세를 고쳐 다시 승인받는 동안과 그 뒤에도 통과한다", () => {
  const t = make();
  t.approve();
  t.prompt();
  t.delegate();
  t.write("scripts/a.js", "worker\n");
  t.write("projects/harness/SPEC.md", specOf(["scripts/b.js"]));
  silent(t.stop());
  t.prompt();
  t.write("scripts/a.js", "worker 2\n");
  silent(t.stop());
  t.prompt();
  t.approve();
  t.write("scripts/a.js", "worker 3\n");
  silent(t.stop());
  assert.equal(t.run("").code, 0);
});

check("G 다른 세션의 위임 기록은 인정하지 않는다", () => {
  const t = make();
  t.dispatch("harness", { session: "T" });
  t.prompt();
  t.write("scripts/a.js");
  caught(t.stop(), "맡긴 파일이 아님: scripts/a.js");
  t.dispatch();
  silent(t.stop());
});

check("G files가 없는 옛 기록은 인정하지 않고 오류도 내지 않는다", () => {
  const t = make();
  t.dispatch("harness", { files: undefined });
  t.prompt();
  t.write("scripts/a.js");
  const r = t.stop();
  caught(r, "맡긴 파일이 아님: scripts/a.js");
  lacks(r, "내부 오류");
  const direct = t.run("");
  assert.equal(direct.code, 1, direct.err);
  assert.equal(direct.err, "");
});

check("G 자체 저장소가 있는 작업의 research/는 세지 않는다", () => {
  const t = make();
  t.prompt();
  t.write("projects/demo/research/a.md");
  t.write("projects/demo/research/sub/b.md");
  silent(t.stop());
  t.prompt();
  t.write("projects/demo/src/research/c.md");
  caught(t.stop(), "projects/demo/src/research/c.md");
});

check("G 기존 기준점은 유지하고 세션끼리 건드리지 않는다", () => {
  const t = make();
  t.prompt();
  t.write("scripts/a.js");
  t.prompt();
  t.prompt("다른 세션", { session_id: "T" });
  silent(t.stop({ session_id: "T" }));
  assert.deepEqual(t.state(), ["base-S.json"]);
  caught(t.stop(), "scripts/a.js");
});

check("H stop_hook_active면 막지 않고 기준점을 남긴다", () => {
  const t = make();
  t.prompt();
  t.write("scripts/a.js");
  silent(t.stop({ stop_hook_active: true }));
  assert.deepEqual(t.state(), ["base-S.json"]);
  t.prompt();
  caught(t.stop(), "scripts/a.js");
});

check("I 첫 줄이 정확히 변경 승인이면 기준점을 새로 만든다", () => {
  const t = make();
  t.prompt();
  t.write("scripts/a.js");
  for (const text of ["변경 승인해", " 변경 승인", "설명\n변경 승인"]) t.prompt(text);
  caught(t.stop(), "scripts/a.js");
  passes(t.prompt("변경 승인\n계속해"));
  silent(t.stop());
});

check("J 직접 실행은 마지막 커밋 뒤의 위임 기록을 모두 인정한다", () => {
  const t = make(), demo = path.join(t.root, "projects/demo");
  let r = t.run("");
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.trim(), "LINT_OK");
  t.write("scripts/a.js");
  t.write("projects/demo/src/a.js");
  t.write("projects/demo/research/a.md");
  t.dispatch("harness", { ts: 1000 });
  r = t.run("");
  assert.equal(r.code, 1, r.err);
  assert.equal(r.out.trim(), "LINT_FAIL 마지막 커밋 뒤에 승인받아 맡긴 파일이 아님: projects/demo/src/a.js, scripts/a.js");
  t.dispatch("harness", { session: "T" });
  t.dispatch("demo", { session: "U" });
  r = t.run("");
  assert.equal(r.code, 0, r.out);
  assert.equal(r.out.trim(), "LINT_OK");
  clean.GIT_COMMITTER_DATE = "2099-01-01T00:00:00Z";
  try { git(demo, "commit", "-qm", "later", "--allow-empty"); }
  finally { delete clean.GIT_COMMITTER_DATE; }
  r = t.run("");
  assert.equal(r.code, 1, r.out);
  assert.ok(r.out.trim().endsWith("아님: projects/demo/src/a.js"), r.out);
  assert.deepEqual(t.state(), []);
});

check("K 오류는 알리되 막지 않고 off면 아무것도 하지 않는다", () => {
  const t = make();
  let r = t.run("{broken");
  passes(r);
  assert.ok(r.err.includes("내부 오류"), r.err);
  t.prompt();
  t.write("scripts/a.js");
  t.log("dispatches.jsonl", "x");
  fs.appendFileSync(path.join(t.root, ".runtime/dispatches.jsonl"), "{broken\n");
  r = t.stop();
  passes(r);
  assert.ok(r.err.includes("내부 오류"), r.err);
  const off = { AGENTS_GUARD: "off" };
  silent(t.hook("Stop", {}, off));
  silent(t.hook("UserPromptSubmit", { prompt: "x", session_id: "OFF" }, off));
  r = t.run("", off);
  silent(r);
  assert.equal(r.out, "");
  assert.deepEqual(t.state(), ["base-S.json"]);
});

check("K 경로 문자가 든 session_id와 tool_use_id는 거부한다", () => {
  const t = make();
  for (const r of [
    t.prompt("x", { session_id: "../../escape" }),
    t.pre("t1", { session_id: "a\\b" }),
    t.pre("../../escape"),
  ]) {
    passes(r);
    assert.ok(r.err.includes("파일 이름에 쓸 수 없다"), r.err);
  }
  assert.deepEqual(t.state(), []);
  assert.ok(!fs.existsSync(path.join(t.root, "escape.json")));
});

check("L 승인 없이 셸로 기존 파일 4개를 고치면 F와 G가 잡는다", () => {
  const t = make();
  t.prompt();
  caught(t.shell(() => NAMES.forEach(name => t.write(name))), ...NAMES);
  caught(t.stop(), `이 세션에서 승인받아 맡긴 파일이 아님: ${NAMES.join(", ")}`);
});

check("L 위임한 파일을 팀장이 셸로 덧고치면 F가 잡고 워커의 수정은 통과한다", () => {
  const t = make();
  t.approve();
  t.prompt();
  t.delegate();
  t.agent("SubagentStart", "executor", Date.now() - 2000);
  t.write("scripts/a.js", "worker\n");
  t.agent("SubagentStop", "executor", Date.now() - 1000);
  silent(t.stop());
  t.prompt();
  caught(t.shell(() => t.write("scripts/a.js", "worker\nlead\n")), "scripts/a.js", "팀장이 셸로");
  silent(t.stop());
});

check("L 위임했어도 범위 밖을 덧고치면 G가 잡는다", () => {
  const t = make();
  t.approve();
  t.prompt();
  t.delegate();
  t.write("scripts/a.js", "worker\n");
  const r = t.shell(() => { t.write("scripts/a.js", "lead\n"); t.write("scripts/b.js"); });
  caught(r, "scripts/a.js", "scripts/b.js");
  const end = t.stop();
  caught(end, "맡긴 파일이 아님: scripts/b.js");
  lacks(end, "scripts/a.js");
});

process.exit(failed ? 1 : 0);
