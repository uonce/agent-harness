import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../scripts/guard.mjs"), [dir, only = "ABCDEFG"] = process.argv.slice(2);
let failed = 0;
const check = (name, body) => { if (!only.includes(name[0])) return; try { body(); console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message.split("\n").slice(0, 6).join(" ")}`); } };
const SPEC = `# SPEC

## 스텝

### [ ] 1. 구현 (execute)
- 수정 허용 파일: \`src/a.js\`, \`docs/*.md\`
- 완료 체크: \`node -e 0\`

\`\`\`bash
### [ ] 9. 가짜 (execute)
\`\`\`

### [ ] 2. 다른 구현 (execute)
- 수정 허용 파일: \`src/b.js\`
- 완료 체크: \`node -e 0\`

### [ ] 3. 리뷰 (review)
- 수정 허용 파일: 없음(읽기 전용)

### [ ] 4. 범위 없음 (execute)
- 완료 체크: \`node -e 0\`
`;
let count = 0;
function make() {
  const root = path.join(dir, `r${++count}`), rt = path.join(root, ".runtime"), logs = path.join(root, "logs"), sub = path.join(logs, "S", "subagents");
  for (const d of [sub, path.join(root, "projects/demo/src"), path.join(root, "projects/demo/docs"), path.join(root, "projects/harness"), path.join(root, "scripts")]) fs.mkdirSync(d, { recursive: true });
  const spec = path.join(root, "projects/demo/SPEC.md"); fs.writeFileSync(spec, SPEC);
  const raw = (input, env = {}) => { const e = { ...process.env, ...env }; if (!("AGENTS_GUARD" in env)) delete e.AGENTS_GUARD; const r = spawnSync("node", [script, root], { input, env: e, encoding: "utf8" }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  const hook = (event, x = {}, env) => raw(JSON.stringify({ hook_event_name: event, session_id: "S", transcript_path: path.join(logs, "S.jsonl"), cwd: root, ...x }), env);
  const say = prompt => hook("UserPromptSubmit", { prompt });
  const call = (id, prompt, subagent_type = "executor", env) => hook("PreToolUse", { tool_name: "Agent", tool_use_id: id, tool_input: { description: "d", prompt, subagent_type } }, env);
  const meta = (agent, id) => fs.writeFileSync(path.join(sub, `agent-${agent}.meta.json`), JSON.stringify({ toolUseId: id }));
  const edit = (file, x = {}, tool = "Write") => hook("PreToolUse", { tool_name: tool, tool_input: { [tool === "NotebookEdit" ? "notebook_path" : "file_path"]: path.isAbsolute(file) ? file : `${root}${path.sep}${file}` }, agent_id: "w", agent_type: "executor", ...x });
  const bash = (command, agent_type, tool_name = "Bash") => hook("PreToolUse", { tool_name, tool_input: { command }, ...(agent_type ? { agent_id: "r", agent_type } : {}) });
  const rows = name => fs.existsSync(path.join(rt, name)) ? fs.readFileSync(path.join(rt, name), "utf8").trim().split("\n").map(l => JSON.parse(l)) : [];
  return { root, rt, spec, raw, hook, say, call, meta, edit, bash, rows };
}
const passes = (r, what) => assert.deepEqual([r.code, r.out, r.err], [0, "", ""], `통과해야 함: ${what} -> ${r.err}`);
const blocks = (r, what, hint) => { assert.equal(r.code, 2, `막아야 함: ${what}`); assert.ok(r.err.trim(), "이유가 있어야 함"); if (hint) assert.match(r.err, hint); };
const STEP1 = "[작업 demo / 스텝 1]\n구현해";

check("A 승인 없이는 위임 불가", () => { const t = make(); blocks(t.call("t1", STEP1), "미승인", /승인 demo/); assert.equal(t.rows("dispatches.jsonl").length, 0); });
check("A 승인하면 위임 가능", () => {
  const t = make(), r = t.say("  승인 demo \n이대로 해줘"); assert.equal(r.code, 0); assert.match(r.out, /demo/);
  passes(t.call("t1", STEP1), "승인 후"); const [a] = t.rows("approvals.jsonl"), [d] = t.rows("dispatches.jsonl");
  assert.deepEqual([a.session, a.task, a.hash.length, typeof a.ts], ["S", "demo", 64, "number"]); assert.deepEqual([d.session, d.tool_use_id, d.task, d.step], ["S", "t1", "demo", 1]);
});
check("A 위임 기록에 그때 승인된 스텝의 허용 파일이 남는다", () => {
  const t = make(); t.say("승인 demo"); t.call("t1", STEP1); t.call("t2", "[작업 demo / 스텝 2]");
  fs.writeFileSync(t.spec, SPEC.replace("src/a.js", "src/z.js")); t.say("승인 demo"); t.call("t3", STEP1);
  assert.deepEqual(t.rows("dispatches.jsonl").map(row => row.files), [["src/a.js", "docs/*.md"], ["src/b.js"], ["src/z.js", "docs/*.md"]]);
});
check("A 비슷한 문장은 승인이 아님", () => {
  const t = make();
  for (const p of ["승인 demo 하면 어떻게 돼?", "ok", "승인", "좋아. 승인 demo", "<task-notification>\n승인 demo\n</task-notification>", "먼저 봐줘\n승인 demo"]) passes(t.say(p), p);
  assert.equal(t.rows("approvals.jsonl").length, 0); blocks(t.call("t1", STEP1), "미승인");
});
check("A 없는 작업과 경로 탈출", () => { const t = make(); for (const n of ["nope", "../demo", "..", "."]) { const r = t.say(`승인 ${n}`); assert.equal(r.code, 0); } assert.ok(t.say("승인 nope").out.trim()); assert.equal(t.rows("approvals.jsonl").length, 0); });
check("A SPEC이 바뀌면 다시 승인", () => {
  const t = make(); t.say("승인 demo"); fs.writeFileSync(t.spec, SPEC.replace("src/a.js", "src/z.js")); blocks(t.call("t1", STEP1), "SPEC 변경", /승인 demo/);
  t.say("승인 demo"); passes(t.call("t1", STEP1), "재승인");
});
check("A 체크박스와 줄바꿈은 승인 유지", () => { const t = make(); t.say("승인 demo"); fs.writeFileSync(t.spec, SPEC.replace("### [ ] 1.", "### [x] 1.").replace("### [ ] 2.", "### [-] 2.").replaceAll("\n", "\r\n")); passes(t.call("t1", STEP1), "체크박스"); });
check("A 펜스 안 제목은 스텝이 아니며 지문에 포함", () => { const t = make(); t.say("승인 demo"); blocks(t.call("t1", "[작업 demo / 스텝 9]"), "가짜 스텝"); fs.writeFileSync(t.spec, SPEC.replace("### [ ] 9.", "### [x] 9.")); blocks(t.call("t2", STEP1), "펜스 내용 변경"); });
check("A 결정 기록은 승인 유지", () => {
  const t = make(), note = "\n## 결정 기록\n- 첫 결정\n\n```\n## 펜스 안\n```\n- 둘째\n\n## 하지 않을 것\n- 없음\n", write = text => fs.writeFileSync(t.spec, SPEC + text);
  write(note); t.say("승인 demo"); write(note.replace("- 둘째", "- 둘째\n- 셋째: 바꿈")); passes(t.call("t1", STEP1), "결정 추가");
  write(note.replace("- 없음", "- 바뀜")); blocks(t.call("t1", STEP1), "다른 구간 변경", /승인 demo/);
  write(note.replace("- 둘째", "### [ ] 8. 몰래 (execute)\n- 수정 허용 파일: `x.js`")); blocks(t.call("t1", "[작업 demo / 스텝 8]"), "결정 기록 안의 스텝"); blocks(t.call("t1", STEP1), "형식 오류");
});
check("A 승인 취소", () => { const t = make(); t.say("승인 demo"); t.say("승인 취소 demo"); blocks(t.call("t1", STEP1), "취소"); });
check("A 다른 세션에서도 유효", () => { const t = make(); t.say("승인 demo"); passes(t.hook("PreToolUse", { session_id: "S9", tool_name: "Agent", tool_use_id: "x", tool_input: { prompt: STEP1, subagent_type: "executor" } }), "다른 세션"); });
check("B 표식·스텝·종류·범위", () => {
  const t = make(); t.say("승인 demo");
  for (const p of ["구현해", "[작업 demo / 스텝 7]", "[작업 nope / 스텝 1]", "[작업 ../demo / 스텝 1]", "[작업 demo / 스텝 3]", "[작업 demo / 스텝 4]"]) blocks(t.call("t", p), p);
  for (const type of ["reviewer", "Explore", undefined]) passes(t.call("t", "아무거나", type ?? null), `${type}`);
  fs.rmSync(t.spec); blocks(t.call("t", STEP1), "SPEC 없음");
});
check("C 허용 파일만 수정", () => {
  const t = make(); t.say("승인 demo"); t.call("t1", STEP1); t.meta("w", "t1");
  for (const f of ["projects/demo/src/a.js", "projects/demo/docs/x.md", "projects/demo/HANDOFF.md", "projects/demo/src/../src/a.js"]) passes(t.edit(f), f);
  for (const f of ["projects/demo/src/b.js", "projects/demo/SPEC.md", "projects/demo/docs/sub/x.md", "src/a.js", "HANDOFF.md", "projects/demo/docs/../src/b.js", path.join(dir, "..", "..", "밖.txt")]) if (!f.includes("밖")) blocks(t.edit(f), f);
  for (const tool of ["Edit", "MultiEdit", "NotebookEdit"]) blocks(t.edit("projects/demo/src/b.js", {}, tool), tool);
  passes(t.edit("projects/demo/src/a.js", { cwd: path.join(t.root, "projects/demo"), tool_input: { file_path: "src/a.js" } }), "상대 경로");
  blocks(t.edit("", { cwd: path.join(t.root, "projects/demo"), tool_input: { file_path: "src/b.js" } }), "상대 경로");
  if (process.platform === "win32") passes(t.edit(path.join(t.root, "projects/demo/src/a.js").toUpperCase()), "대소문자");
});
check("C 관제탑 밖은 임시 폴더만", () => { const t = make(); t.say("승인 demo"); t.call("t1", STEP1); t.meta("w", "t1"); passes(t.edit(path.join(dir, "outside.txt")), "임시"); blocks(t.edit(path.join(path.parse(process.cwd()).root, "harness-outside.txt")), "밖"); });
check("C 링크 우회 차단", () => { const t = make(); t.say("승인 demo"); t.call("t1", STEP1); t.meta("w", "t1"); fs.rmSync(path.join(t.root, "projects/demo/docs"), { recursive: true }); fs.symlinkSync(path.join(t.root, "scripts"), path.join(t.root, "projects/demo/docs"), "junction"); blocks(t.edit("projects/demo/docs/x.md"), "링크"); });
check("C 위임 연결", () => {
  const t = make(); blocks(t.edit("projects/demo/src/a.js"), "위임 없음");
  t.say("승인 demo"); t.call("t1", STEP1); t.call("t2", "[작업 demo / 스텝 2]");
  passes(t.edit("projects/demo/src/b.js"), "meta 없음"); t.meta("w", "t1"); blocks(t.edit("projects/demo/src/b.js"), "스텝 1 워커가 스텝 2 파일"); t.meta("w", "gone"); blocks(t.edit("projects/demo/src/a.js"), "기록 없는 id");
  t.meta("w", "t1"); fs.appendFileSync(t.spec, "\n변경\n"); blocks(t.edit("projects/demo/src/a.js"), "SPEC 변경 뒤");
});
check("C harness 작업의 기준은 루트", () => { const t = make(); fs.writeFileSync(path.join(t.root, "projects/harness/SPEC.md"), SPEC.replace("src/a.js", "scripts/x.mjs")); t.say("승인 harness"); passes(t.call("t1", "[작업 harness / 스텝 1]"), "위임"); t.meta("w", "t1"); passes(t.edit("scripts/x.mjs"), "루트"); passes(t.edit("projects/harness/HANDOFF.md"), "HANDOFF"); blocks(t.edit("projects/harness/scripts/x.mjs"), "작업 폴더"); });
const LEAD = { agent_id: undefined, agent_type: undefined };
const TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const rootOutside = path.join(path.parse(process.cwd()).root, "harness-outside.txt");
check("C 팀장은 검사 장치만 못 고침", () => {
  const t = make();
  for (const f of ["projects/demo/SPEC.md", "me/a/b.md", "projects/demo/src/b.js", "AGENTS.md", "README.md", "roles/LEAD.md", "tests/a.mjs", ".claude/agents/reviewer.md", "projects/demo/scripts/a.mjs", "projects/demo/config.json", "scripts.md", "sub/config.json", ".gitignore"]) passes(t.edit(f, LEAD), f);
  for (const f of ["scripts/guard.mjs", "scripts/sub/new.mjs", "scripts/.hidden", ".githooks/pre-commit", ".claude/settings.json", ".claude/settings.local.json", "config.json", "me/../scripts/x.mjs", "projects/demo/../../config.json", ".git/config", "projects/demo/.git/config"]) for (const tool of TOOLS) blocks(t.edit(f, LEAD, tool), `${tool} ${f}`, /executor/);
  blocks(t.edit(".runtime/x", LEAD), ".runtime");
  for (const f of [path.join(dir, "outside.txt"), rootOutside]) passes(t.edit(f, LEAD), f);
  if (process.platform === "win32") { passes(t.edit(path.join(t.root, "projects/demo/SPEC.md").toUpperCase(), LEAD), "대소문자 허용"); blocks(t.edit(path.join(t.root, "scripts/x.mjs").toUpperCase(), LEAD), "대소문자 차단"); blocks(t.edit("config.json::$DATA", LEAD), "대체 스트림"); }
});
check("B 팀장의 링크 우회 차단", () => {
  const t = make(), away = path.join(dir, `lead${count}`); fs.mkdirSync(path.join(away, "src"), { recursive: true });
  fs.symlinkSync(path.join(t.root, "scripts"), path.join(t.root, "me"), "junction"); blocks(t.edit("me/x.mjs", LEAD), "me 링크");
  fs.symlinkSync(away, path.join(t.root, "projects/link"), "junction");
  for (const f of ["projects/link/src/a.js", path.join(away, "src/a.js")]) passes(t.edit(f, LEAD), f);
  passes(t.edit("projects/link/SPEC.md", LEAD), "링크 작업의 SPEC"); passes(t.edit("projects/link/research/a.md", { agent_type: "researcher" }), "링크 작업의 조사");
});
check("D researcher는 research 폴더만", () => {
  const t = make(), who = { agent_type: "researcher" };
  for (const f of ["projects/demo/research/a.md", "projects/harness/research/sub/b.md", "projects/new/research/c.md"]) for (const tool of TOOLS) passes(t.edit(f, who, tool), `${tool} ${f}`);
  for (const f of ["projects/demo/SPEC.md", "projects/demo/HANDOFF.md", "projects/demo/research", "projects/demo/research/../src/a.js", "projects/demo/src/research/a.md", "research/a.md", "me/a.md", path.join(dir, "outside.txt"), rootOutside]) blocks(t.edit(f, who), f, /research\//);
  fs.mkdirSync(path.join(t.root, "projects/demo/research")); fs.symlinkSync(path.join(t.root, "scripts"), path.join(t.root, "projects/demo/research/out"), "junction"); blocks(t.edit("projects/demo/research/out/x.mjs", who), "링크");
});
check("D 그 밖의 서브에이전트는 루트 안에 못 씀", () => {
  const t = make();
  for (const agent_type of ["general-purpose", "Explore", undefined]) {
    for (const f of ["projects/demo/SPEC.md", "me/a.md", "projects/demo/research/a.md", "scripts/x.mjs"]) blocks(t.edit(f, { agent_type }), `${agent_type} ${f}`, /executor.*researcher/);
    passes(t.edit(path.join(dir, "outside.txt"), { agent_type }), `${agent_type} 루트 밖`); blocks(t.edit(".runtime/x", { agent_type }), ".runtime");
  }
  for (const agent_type of ["reviewer", "deep-analyst"]) for (const f of ["me/a.md", path.join(dir, "outside.txt")]) blocks(t.edit(f, { agent_type }), `${agent_type} ${f}`, /읽기 전용/);
});
check("G 새 규칙의 내부 오류", () => {
  const t = make(); fs.symlinkSync(path.join(t.root, "gone"), path.join(t.root, "broken"), "junction");
  blocks(t.edit("broken/a.md", { agent_type: "researcher" }), "researcher", /내부 오류/);
  for (const x of [LEAD, { agent_type: "general-purpose" }]) { const r = t.edit("broken/a.md", x); assert.equal(r.code, 0, r.err); assert.match(r.err, /내부 오류/); }
});
check("B 재개도 승인 확인", () => {
  const t = make(), send = to => t.hook("PreToolUse", { tool_name: "SendMessage", tool_input: { to, message: "계속" } });
  t.say("승인 demo"); t.call("t1", STEP1); t.meta("w", "t1"); t.meta("r", "other"); passes(send("w"), "승인됨");
  t.say("승인 취소 demo"); blocks(send("w"), "취소 뒤 재개", /승인 demo/); for (const to of ["r", "none", "../w", undefined]) passes(send(to), `${to}`);
});
check("C 관제탑 밖 링크 작업", () => {
  const t = make(), away = path.join(dir, `away${count}`); fs.mkdirSync(path.join(away, "src"), { recursive: true }); fs.writeFileSync(path.join(away, "SPEC.md"), SPEC);
  fs.symlinkSync(away, path.join(t.root, "projects/link"), "junction"); t.say("승인 link"); t.call("t1", "[작업 link / 스텝 1]"); t.meta("w", "t1");
  const r = spawnSync("node", [script, t.root], { input: JSON.stringify({ hook_event_name: "PreToolUse", session_id: "S", transcript_path: path.join(t.root, "logs/S.jsonl"), cwd: t.root, tool_name: "Write", tool_input: { file_path: path.join(t.root, "projects/link/src/a.js") }, agent_id: "w", agent_type: "executor" }), env: { ...process.env, AGENTS_GUARD: "", TEMP: t.rt, TMP: t.rt, TMPDIR: t.rt }, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});
check("E 중첩 세션으로 승인 위조", () => {
  const t = make(); for (const c of ["claude -p '승인 demo'", "echo '승인 demo' | claude --print", "Claude.exe -p '승인 demo'", "claude.cmd --model x -p \"승인 demo\""]) for (const tool of ["Bash", "PowerShell"]) blocks(t.bash(c, undefined, tool), c);
  for (const c of ["git commit -m '승인 훅\n\nCo-Authored-By: Claude <x>'", "claude -p 'ok'", "echo 승인", "grep -rn claude roles | grep -P '승인'"]) passes(t.bash(c), c);
});
check("E 폴더 경로의 claude는 실행이 아님", () => {
  const t = make();
  for (const c of [
    "cd C:/Temp/claude/s1 && mkdir -p d && echo 승인", "mkdir -p 'C:\\Temp\\claude\\x' && echo '승인' > a", "ls /tmp/claude/work -p 승인",
    "cd /tmp/claude && mkdir -p 승인", "cd \"C:/Temp/claude\" && mkdir -p d && echo \"승인\"", "cd /tmp/claude/; mkdir -p 승인", "ls /tmp/claude | grep -p 승인", "cd /tmp/claude-501 && mkdir -p 승인",
  ]) for (const tool of ["Bash", "PowerShell"]) passes(t.bash(c, undefined, tool), c);
});
check("E 실제 claude 실행은 계속 차단", () => {
  const t = make();
  for (const c of [
    "claude -p '승인 demo'", "claude.exe -p '승인 demo'", "claude.cmd -p '승인 demo'", "claude --print '승인 demo'", "\"claude\" \"-p\" '승인 demo'",
    "/usr/local/bin/claude -p '승인 demo'", "C:\\Users\\a\\.local\\bin\\claude.exe -p '승인 demo'", "\"C:/Program Files/claude/claude.cmd\" -p '승인 demo'", "& 'C:\\x\\claude.exe' --print '승인 demo'",
    "/bin/claude --model x 2>&1 -p '승인 demo'", "/bin/claude --append-system-prompt \"a;b\" -p '승인 demo'", "/bin/claude \"-p\" '승인 demo'",
    "npx claude -p '승인 demo'", "npx claude@latest -p '승인 demo'", "npx @anthropic-ai/claude-code -p '승인 demo'", "npx -y @anthropic-ai/claude-code@1.2.3 --print '승인 demo'",
    "cd /tmp/claude && claude -p '승인 demo'", "cd x && /bin/claude -p '승인 demo'", "echo '승인 demo' | /bin/claude -p", "A=1 claude -p '승인 demo'", "$env:A='1'; claude -p '승인 demo'",
  ]) for (const tool of ["Bash", "PowerShell"]) blocks(t.bash(c, undefined, tool), c, /중첩 claude/);
});
function repo(folder, installed) {
  fs.mkdirSync(folder, { recursive: true });
  const git = (...args) => assert.equal(spawnSync("git", ["-C", folder, ...args]).status, 0, args.join(" "));
  git("init", "-q");
  if (!installed) return git;
  fs.mkdirSync(path.join(folder, ".githooks"), { recursive: true });
  for (const name of ["pre-commit", "pre-merge-commit"]) fs.writeFileSync(path.join(folder, ".githooks", name), "#!/bin/sh\nexec node scripts/commit-check.mjs\n");
  git("config", "core.hooksPath", ".githooks");
  return git;
}
check("G 커밋 검사를 건너뛰는 명령 차단", () => {
  const t = make(); repo(t.root, true); repo(path.join(t.root, "projects/demo"), true);
  for (const c of [
    "git commit --no-verify -m x", "git commit -n -m x", "git commit -nm x", "git commit -anm x", "git commit -m x --no-veri", "git commit -m x --no-verif", "git -C C:/x commit -n", "git -c user.name=a commit --no-verify -m x",
    "git.exe commit -n", "\"C:/Program Files/Git/cmd/git.exe\" commit -n -m x", "A=1 git commit -n", "git status && git commit -n", "git status; git commit -n", "echo x | git commit -n -F -", "git status\ngit commit -n -m x",
    "git commit 2>&1 -n -m x", "git commit -m x 2>/dev/null --no-verify", "bash -c 'git commit -n -m x'", "sh -lc \"git commit --no-verify -m x\"", "cmd /c \"git commit -n\"", "powershell -Command \"git commit -n\"",
    "eval 'git commit -n'", "echo $(git commit -n -m x)", "echo \"$(git commit -n -m x)\"", "git commit -m \"$(date)\" -n", "if true; then git commit -n; fi", "bash <<EOF\ngit commit -n\nEOF",
    "git commit -m \"$(cat <<'EOF'\nit's (a) message\nEOF\n)\" -n", "cat <<'EOF' > f\nx\nEOF\ngit commit -n -m x",
  ]) blocks(t.bash(c), c, /no-verify/);
  for (const c of ["git commit -n -m x", "git commit `\n -n -m x", "git commit -m @'\nit's\n'@ --no-verify", "if ($?) { git commit -n -m x }", "& \"C:\\Git\\cmd\\git.exe\" commit -n"]) blocks(t.bash(c, undefined, "PowerShell"), c, /no-verify/);
  blocks(t.bash("git commit -n -m x", "executor"), "executor", /no-verify/);
});
check("G core.hooksPath 변경 차단", () => {
  const t = make(); repo(t.root, true);
  for (const c of [
    "git -c core.hooksPath= commit -m x", "git -c core.hookspath=/dev/null commit -m x", "git -c 'core.hooksPath=x' status", "git -C C:/x -c core.hooksPath=x commit -m x", "git --config-env=core.hooksPath=V commit -m x", "git --config-env core.hooksPath=V commit -m x",
    "git config core.hooksPath x", "git config core.hooksPath ''", "git config --local core.hooksPath x", "git config --global core.HooksPath x", "git -C x config core.hooksPath .git/hooks", "git config --unset core.hooksPath", "git config set core.hooksPath x", "git config unset core.hooksPath",
    "git config --replace-all core.hooksPath x", "git config --remove-section core", "git config rename-section core other",
  ]) for (const tool of ["Bash", "PowerShell"]) blocks(t.bash(c, undefined, tool), c, /hooksPath/);
  for (const c of ["GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=x git commit -m x", "export GIT_CONFIG_GLOBAL=/tmp/x; git commit -m x", "env GIT_CONFIG_PARAMETERS=x git commit -m x"]) blocks(t.bash(c), c, /GIT_CONFIG/);
  for (const c of ["$env:GIT_CONFIG_COUNT='1'; git commit -m x", "$env:GIT_CONFIG_COUNT = 1; git commit -m x", "Set-Item env:GIT_CONFIG_COUNT 1; git commit -m x"]) blocks(t.bash(c, undefined, "PowerShell"), c, /GIT_CONFIG/);
});
check("G 글자만 들어 있는 명령은 통과", () => {
  const t = make(); repo(t.root, true);
  for (const c of [
    "git commit -m \"fix -n handling\"", "git commit -m '--no-verify 금지'", "git commit -m -n", "git commit -am \"a -n b\"", "git commit -mn", "git commit --message \"-n\"", "git commit -F -n.txt", "git commit -m x -- -n", "git commit --no-verbose -m x", "git commit -uno -m x",
    "git log -n 5", "git log --grep='--no-verify'", "git grep 'git commit -n'", "grep -rn 'git commit --no-verify' roles", "echo 'git -c core.hooksPath=x'", "git config --get core.hooksPath", "git config core.hooksPath", "git config core.hooksPath 2>/dev/null", "git config get core.hooksPath", "git config user.name core.hooksPath",
    "node scripts/commit-check.mjs install", "grep GIT_CONFIG_COUNT= scripts", "git commit -m 'GIT_CONFIG_COUNT=1 설명'", "GIT_CONFIG_GLOBAL=/tmp/x git init", "git commit -m x # --no-verify", "git merge -n x",
    "git commit -m \"$(cat <<'EOF'\n제목\n\n- git commit -n 과 --no-verify 를 막는다 (a) it's\ngit config core.hooksPath x\nEOF\n)\"", "git commit -F - <<EOF\ngit commit -n\nEOF", "git commit -m \"a\ngit commit -n\"",
  ]) passes(t.bash(c), c);
  for (const c of ["git commit -m @'\n-n 과 --no-verify, it's\ngit commit -n\n'@", "git commit -m \"say `\"-n`\"\"", "git -C C:\\work\\ commit -m x"]) passes(t.bash(c, undefined, "PowerShell"), c);
});
check("G 훅이 없는 저장소가 있으면 커밋 차단", () => {
  const t = make(), git = repo(t.root, false), install = /commit-check\.mjs install/;
  blocks(t.bash("git commit -m x"), "미설치", install); passes(t.bash("git status"), "조회");
  repo(t.root, true); passes(t.bash("git commit -m x"), "설치");
  const demo = repo(path.join(t.root, "projects/demo"), false);
  blocks(t.bash("git -C projects/demo commit -m x"), "작업 저장소", /demo/); blocks(t.bash("git commit -m x", undefined, "PowerShell"), "하나라도", install);
  repo(path.join(t.root, "projects/demo"), true); passes(t.bash("git commit -m x"), "모두 설치");
  demo("config", "core.hooksPath", "other"); blocks(t.bash("git commit -m x"), "다른 값", /demo/); demo("config", "core.hooksPath", ".githooks");
  fs.rmSync(path.join(t.root, ".githooks/pre-commit")); blocks(t.bash("git commit -m x"), "훅 파일 없음", /harness/);
  git("config", "--unset", "core.hooksPath");
});
check("G Z3 병합 훅이 없어도 미설치", () => {
  const t = make(); repo(t.root, true); repo(path.join(t.root, "projects/demo"), true);
  passes(t.bash("git commit -m x"), "둘 다 설치");
  fs.rmSync(path.join(t.root, "projects/demo/.githooks/pre-merge-commit"));
  blocks(t.bash("git commit -m x"), "병합 훅 없음", /demo.*commit-check\.mjs install/);
});
check("G Z4 설치 확인 오류는 커밋을 막는다", () => {
  const t = make(); repo(t.root, true);
  fs.writeFileSync(path.join(t.root, "projects/demo/.git"), "gitdir: missing\n");
  blocks(t.bash("git commit -m x"), "확인 오류", /설치를 확인하지 못했다: .*git/);
  passes(t.bash("git status"), "조회");
});
check("G Z3 병합의 --no-verify 차단", () => {
  const t = make(); repo(t.root, true);
  for (const c of [
    "git merge --no-verify x", "git merge x --no-veri", "git merge --no-verif x", "git merge -n --no-verify x", "git merge -m x --no-verify side", "git merge -S --no-verify x", "git -C C:/x merge --no-verify x",
    "git pull --no-verify", "git pull origin main --no-verif", "git.exe pull --rebase --no-veri", "git status && git merge --no-verify x", "bash -c 'git pull --no-verify'", "git merge --no-verify --abort",
  ]) for (const tool of ["Bash", "PowerShell"]) blocks(t.bash(c, undefined, tool), c, /no-verify/);
  for (const c of [
    "git merge x", "git pull", "git merge -n x", "git merge --no-ff --no-edit x", "git merge --no-verify-signatures x", "git pull --no-verify-signatures", "git merge -m \"see --no-verify docs\" x",
    "git merge -m --no-verify x", "git merge --message \"--no-verify\" x", "git merge x -- --no-verify", "git log --grep='git merge --no-verify'", "git commit -m 'git merge --no-verify'", "git merge-base --is-ancestor a b",
  ]) passes(t.bash(c), c);
});
check("G Z3 병합과 pull도 훅 설치를 확인", () => {
  const t = make(), install = /commit-check\.mjs install/; repo(t.root, false);
  for (const c of ["git merge x", "git merge --no-ff x", "git merge --continue", "git pull", "git pull origin main", "git merge -m --abort x"]) blocks(t.bash(c), c, install);
  for (const c of ["git merge --abort", "git merge --quit", "git -C C:/x merge --abort", "git merge-base a b", "git fetch"]) passes(t.bash(c), c);
  repo(t.root, true);
  for (const c of ["git merge x", "git pull"]) passes(t.bash(c), c);
});
check("D 읽기 명령 허용", () => {
  const t = make();
  for (const c of ["git status", "git -C C:/x status --short; git -C C:/x diff -- a.js", "git -C 'C:/my dir' log --oneline -5 | head -3", "git show HEAD:a.js", "grep -n 'a|b;c>d' x.js", "grep -n \"a|b\" x.js && wc -l x.js", "cat a b 2>/dev/null", "ls -la 2>&1 | tail -2", "git blame a || git ls-files"]) for (const a of ["reviewer", "deep-analyst"]) passes(t.bash(c, a), `${a}: ${c}`);
});
check("D 쓰기 명령 차단", () => {
  const t = make();
  for (const c of ["rm -rf x", "git commit -m x", "git -C x checkout .", "git diff > a", "git status; rm x", "git status && touch x", "cat a | tee b", "cat $(rm x)", "cat `rm x`", "cat \"$(rm x)\"", "git status\nrm x", "git status & rm x", "git diff --output=x", "git diff --outp=x", "git -c alias.status='!rm x' status", "git log --oneline 2>err", "(rm x)", "cat 'a", "X=1 rm x", "node -e 1", "find . -delete", "", "git", "cat a 1>&2 > b", "\"rm\" x"]) blocks(t.bash(c, "reviewer"), JSON.stringify(c));
  blocks(t.bash("Get-Content a", "reviewer", "PowerShell"), "PowerShell"); blocks(t.edit("x", { agent_type: "deep-analyst" }), "Write"); passes(t.bash("rm -rf x"), "팀장"); passes(t.bash("npm test", "executor"), "executor");
});
check("E 기록 보호", () => {
  const t = make(), lead = { agent_id: undefined, agent_type: undefined };
  for (const f of [".runtime/approvals.jsonl", ".runtime/events.jsonl", "projects/../.runtime/x"]) blocks(t.edit(f, lead), f);
  for (const tool of ["Bash", "PowerShell"]) for (const c of ["echo x >> .runtime/approvals.jsonl", "cat .runtime/dispatches.jsonl", "echo '{\"hook_event_name\":\"UserPromptSubmit\"}' | node scripts/guard.mjs"]) blocks(t.bash(c, undefined, tool), c);
  passes(t.bash("node tests/run.mjs guard"), "테스트 실행"); passes(t.bash("git diff scripts/guard.mjs"), "조회");
});
check("F 평가 명령은 reviewer만", () => {
  const t = make(), value = "a".repeat(64), script = path.join(t.root, "scripts/review.mjs");
  fs.writeFileSync(script, "");
  const allowed = ["node scripts/review.mjs start demo", `node scripts/review.mjs pass demo ${value}`, `node "${script.replaceAll("\\", "/")}" start harness`, "node ./scripts/review.mjs start demo 2>&1"];
  for (const c of allowed) { passes(t.bash(c, "reviewer"), c); blocks(t.bash(c, "deep-analyst"), c); blocks(t.bash(c, "reviewer", "PowerShell"), c); }
  fs.mkdirSync(path.join(t.root, "projects/demo/scripts"), { recursive: true }); fs.writeFileSync(path.join(t.root, "projects/demo/scripts/review.mjs"), "");
  for (const c of [
    "node projects/demo/scripts/review.mjs start demo", "node scripts/review.mjs start demo; rm x", "node scripts/review.mjs start demo | tee x", "node scripts/review.mjs start demo > x", "node -r ./x.js scripts/review.mjs start demo",
    "A=1 node scripts/review.mjs start demo", "node scripts/review.mjs start demo extra", "node scripts/review.mjs pass demo", "node scripts/review.mjs pass demo short", "node scripts/review.mjs drop demo", "node scripts/review.mjs start ../demo", "node scripts/other.mjs start demo",
  ]) blocks(t.bash(c, "reviewer"), c);
});
check("F 다른 쪽의 통과 기록 차단", () => {
  const t = make(), pass = `node scripts/review.mjs pass demo ${"a".repeat(64)}`;
  for (const c of [pass, `cd x && node C:/h/scripts/review.mjs pass demo v`, `bash -c '${pass}'`, `node.exe "scripts/review.mjs" "pass" demo v`, `echo $(${pass})`]) for (const who of [undefined, "executor", "researcher", "general-purpose"]) blocks(t.bash(c, who), `${who} ${c}`, /reviewer/);
  blocks(t.bash(pass, undefined, "PowerShell"), "PowerShell", /reviewer/);
  for (const c of ["grep -n pass scripts/review.mjs", "cat scripts/review.mjs", "git diff scripts/review.mjs", "node scripts/review.mjs start demo", "node tests/run.mjs review", "echo 'node scripts/review.mjs pass demo v'"]) passes(t.bash(c), c);
  for (const who of [undefined, "executor", "reviewer"]) for (const tool of ["Bash", "PowerShell"]) blocks(t.bash("cat .runtime/reviews.jsonl", who, tool), `${who} ${tool}`);
  blocks(t.edit(".runtime/reviews.jsonl", LEAD), "편집");
  for (const c of ["claude -p '평가 생략 demo'", "echo '평가 생략 demo' | claude --print"]) blocks(t.bash(c), c, /중첩 claude/);
});
check("F 사용자의 평가 생략", () => {
  const t = make(), demo = path.join(t.root, "projects/demo");
  assert.match(t.say("평가 생략 demo").out, /기록하지 못했다.*git 저장소가 아니/);
  repo(demo, false); fs.writeFileSync(path.join(demo, "새 파일.txt"), "x\n");
  for (const p of ["평가 생략", "평가 생략 demo 해줘", "먼저\n평가 생략 demo", "평가 생략해 demo", "좋아. 평가 생략 demo"]) passes(t.say(p), p);
  assert.equal(t.rows("reviews.jsonl").length, 0);
  const r = t.say("  평가 생략 demo \n이유");
  assert.equal(r.code, 0, r.err); assert.match(r.out, /새 파일\.txt/);
  const [row] = t.rows("reviews.jsonl");
  assert.deepEqual([row.kind, row.task, row.repo, Object.keys(row.files).includes("새 파일.txt"), typeof row.ts], ["skip", "demo", "demo", true, "number"]);
  assert.equal(t.rows("approvals.jsonl").length, 0);
});
check("G GITHEAD_를 바꾸고 커밋할 수 없다", () => {
  const t = make(); repo(t.root, true);
  blocks(t.bash("GITHEAD_abc=x git commit -m x"), "bash", /GITHEAD_/);
  blocks(t.bash("$env:GITHEAD_abc='x'; git commit -m x", undefined, "PowerShell"), "PowerShell", /GITHEAD_/);
});
check("G 오류와 끄기", () => {
  const t = make();
  for (const input of ["", "not json", "null"]) { const r = t.raw(input); assert.deepEqual([r.code, r.out, r.err.trim().split("\n").length, r.err.trim().length > 0], [0, "", 1, true], input); }
  passes(t.call("t1", STEP1, "executor", { AGENTS_GUARD: "off" }), "끄기"); passes(t.hook("PreToolUse", { tool_name: "Read", tool_input: { file_path: "x" } }), "Read"); passes(t.hook("Stop"), "다른 이벤트");
  fs.writeFileSync(t.rt, "파일"); blocks(t.call("t1", STEP1), "내부 오류 executor"); blocks(t.edit("projects/demo/src/a.js"), "내부 오류 워커"); passes(t.bash("ls"), "팀장");
});
console.log(failed ? `GUARD_FAILED ${failed}` : "GUARD_OK");
process.exitCode = failed ? 1 : 0;
