import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { baseDir, matchesAllowed, parseMarker, readSpec } from "./spec.mjs";

const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const runtime = path.join(root, ".runtime");
const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const READ_ONLY = ["reviewer", "deep-analyst"];
const GUARDED = ["executor", "researcher", ...READ_ONLY];
const READERS = ["cat", "head", "tail", "ls", "wc", "grep"];
const GIT_READERS = ["status", "diff", "log", "show", "rev-parse", "ls-files", "blame"];
const NESTED_PROMPT = /(?<![\w.-])[Cc][Ll][Aa][Uu][Dd][Ee](?:\.[Ee][Xx][Ee]|\.[Cc][Mm][Dd])?(?![\w.-]).*(?<![\w-])(?:-p|--print)(?![\w-])/;

class Blocked extends Error {}
const block = reason => { throw new Blocked(reason); };

function records(name) {
  let text;
  try { text = fs.readFileSync(path.join(runtime, name), "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return text.split("\n").filter(line => line.trim()).map(line => JSON.parse(line));
}

function append(name, record) {
  fs.mkdirSync(runtime, { recursive: true });
  fs.appendFileSync(path.join(runtime, name), `${JSON.stringify(record)}\n`);
}

const approved = (task, spec) => records("approvals.jsonl").findLast(record => record.task === task)?.hash === spec.hash;

function approve(input) {
  if (typeof input.prompt !== "string") return;
  const found = /^승인 (취소 )?(\S+)$/.exec(input.prompt.trim().split(/\r?\n/)[0].trim());
  if (!found) return;
  const [, cancel, task] = found, spec = readSpec(root, task);
  if (!spec) return void console.log(`[guard] 작업 '${task}'의 SPEC.md가 없어 기록하지 않았다.`);
  append("approvals.jsonl", { ts: Date.now(), session: input.session_id, task, hash: cancel ? null : spec.hash });
  console.log(cancel ? `[guard] '${task}' 승인을 취소했다.` : `[guard] '${task}' 승인을 기록했다 (${spec.hash.slice(0, 8)}).`);
}

function runnable(task, number) {
  const spec = readSpec(root, task);
  if (!spec) block(`작업 '${task}'의 SPEC.md가 없다.`);
  const step = spec.steps.find(other => other.number === number);
  const errors = [...spec.errors, ...step?.errors ?? []];
  if (errors.length) block(`SPEC 형식 오류: ${errors.join("; ")}`);
  if (!step) block(`SPEC에 스텝 ${number}이 없다.`);
  if (step.kind !== "execute") block(`스텝 ${number}의 종류가 execute가 아니다(${step.kind}).`);
  if (!step.files.length) block(`스텝 ${number}에 수정 허용 파일이 없다.`);
  if (!approved(task, spec)) block(`현재 SPEC은 승인되지 않았다. 사용자가 직접 '승인 ${task}'를 입력해야 한다.`);
  return step;
}

function delegate(input) {
  const marker = parseMarker(input.tool_input.prompt);
  if (!marker) block("지시문에 위임 표식 '[작업 <작업명> / 스텝 <번호>]'이 하나 있어야 한다.");
  const { files } = runnable(marker.task, marker.step);
  append("dispatches.jsonl", { ts: Date.now(), session: input.session_id, tool_use_id: input.tool_use_id, task: marker.task, step: marker.step, files });
}

function metaFor(input, agent) {
  if (!agent || !input.transcript_path || /[\\/]/.test(agent)) return null;
  const file = path.join(input.transcript_path.replace(/\.jsonl$/, ""), "subagents", `agent-${agent}.meta.json`);
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

function resume(input) {
  const meta = metaFor(input, input.tool_input.to);
  if (!meta?.toolUseId) return;
  const found = records("dispatches.jsonl").findLast(record => record.tool_use_id === meta.toolUseId);
  if (found) runnable(found.task, found.step);
}

function real(file, cwd) {
  const windows = process.platform === "win32";
  const absolute = windows ? path.resolve(cwd, file) : path.isAbsolute(file) ? file : `${path.resolve(cwd)}/${file}`;
  const top = path.parse(absolute).root;
  let current = top;
  for (let part of absolute.slice(top.length).split(windows ? /[\\/]+/ : /\/+/)) {
    if (windows) part = part.replace(/(?<=[^. ])[. ]+$/, "");
    if (!part || part === ".") continue;
    if (part === "..") { current = path.dirname(current); continue; }
    const next = path.join(current, part);
    try { current = fs.realpathSync.native(next); }
    catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      if (fs.lstatSync(next, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`끊어진 링크: ${next}`);
      current = next;
    }
  }
  return current;
}

function within(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function dispatchesFor(input) {
  const all = records("dispatches.jsonl");
  const meta = metaFor(input, input.agent_id);
  if (!meta) return all.filter(record => record.session === input.session_id);
  return all.filter(record => meta.toolUseId && record.tool_use_id === meta.toolUseId);
}

function scope(input, target) {
  const candidates = dispatchesFor(input);
  if (!candidates.length) block("이 워커의 위임 기록이 없다.");
  const top = real(root, root), reasons = [];
  for (const { task, step: number } of candidates) {
    let step;
    try { step = runnable(task, number); }
    catch (error) {
      if (!(error instanceof Blocked)) throw error;
      reasons.push(error.message);
      continue;
    }
    const handoff = real(path.join(root, "projects", task, "HANDOFF.md"), root);
    if (path.relative(handoff, target) === "") return;
    if (matchesAllowed(path.relative(real(baseDir(root, task), root), target), step.files)) return;
    if (!within(top, target)) {
      if (within(real(os.tmpdir(), root), target)) return;
      reasons.push("관제탑 밖은 임시 폴더만 쓸 수 있다.");
      continue;
    }
    reasons.push(`'${task}' 스텝 ${number}의 허용 파일이 아니다: ${step.files.join(", ")}`);
  }
  block(`수정 범위 밖이다 (${target}). ${[...new Set(reasons)].join(" / ")}`);
}

function segments(command) {
  const list = [];
  let words = [], word = null, bare = "", quote = null;
  const add = (text, unquoted = false) => { word = (word ?? "") + text; if (unquoted) bare += text; };
  const endWord = () => {
    if (word === null) return;
    if (bare.includes("{") && /,|\.\./.test(bare)) block("중괄호 확장은 쓸 수 없다.");
    if (word.startsWith("-") && /[*?[]/.test(bare)) block("옵션에 글롭을 쓸 수 없다.");
    words.push(word);
    word = null;
    bare = "";
  };
  const endSegment = () => { endWord(); list.push(words); words = []; };
  for (let i = 0; i < command.length; i++) {
    const c = command[i], next = command[i + 1];
    if (quote === "'") {
      if (c === "'") quote = null;
      else add(c);
    } else if (c === "`" || c === "$") block("백틱과 $는 작은따옴표 안에서만 쓸 수 있다.");
    else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === "\\" && (next === '"' || next === "\\")) { add(next); i++; }
      else add(c);
    } else if (c === "'" || c === '"') { quote = c; add(""); }
    else if (c === "\\") {
      if (next === undefined || "\r\n$`<>()".includes(next)) block("허용하지 않는 이스케이프다.");
      add(next);
      i++;
    } else if (c === " " || c === "\t") endWord();
    else if (word === null && /^2>(\/dev\/null|&1)(?=$|[ \t;|&])/.test(command.slice(i))) i += /^2>(\/dev\/null|&1)/.exec(command.slice(i))[0].length - 1;
    else if ("<>()\r\n".includes(c)) block("리다이렉트, 괄호, 줄바꿈은 쓸 수 없다.");
    else if (c === "#" && word === null) block("셸 주석은 쓸 수 없다.");
    else if (c === ";") endSegment();
    else if (c === "|") { endSegment(); if (next === "|") i++; }
    else if (c === "&") {
      if (next !== "&") block("백그라운드 실행은 쓸 수 없다.");
      endSegment();
      i++;
    } else add(c, true);
  }
  if (quote) block("닫히지 않은 따옴표가 있다.");
  endSegment();
  return list;
}

function readOnly(command) {
  for (const words of segments(command)) {
    if (READERS.includes(words[0])) continue;
    const at = words[1] === "-C" ? 3 : 1;
    if (words[0] === "git" && GIT_READERS.includes(words[at]) && !words.slice(at + 1).some(word => word.startsWith("--ou"))) continue;
    block(`읽기 전용 역할에 허용되지 않은 명령이다: ${words.join(" ") || "(빈 명령)"}`);
  }
}

const LEAD_FILES = ["projects/*/SPEC*.md", "projects/*/HANDOFF*.md", "me/**/*"];
const RESEARCH_FILES = ["projects/*/research/**/*"];
const WRITERS = "결과물은 executor가, 조사 문서는 researcher가 쓴다.";

function inTower(target) {
  const top = real(root, root);
  if (within(top, target)) return path.relative(top, target);
  const projects = path.join(root, "projects");
  for (const name of fs.existsSync(projects) ? fs.readdirSync(projects) : []) {
    const folder = path.join(projects, name);
    if (!fs.existsSync(folder)) continue;
    const base = real(folder, root);
    if (within(base, target)) return path.join("projects", name, path.relative(base, target));
  }
  return null;
}

function edit(input, target) {
  const role = input.agent_type;
  if (within(real(runtime, root), target)) block(".runtime/은 직접 쓸 수 없다.");
  if (READ_ONLY.includes(role)) block(`${role}는 읽기 전용이다.`);
  if (role === "executor") return scope(input, target);
  const relative = inTower(target);
  if (role === "researcher") {
    if (relative === null || !matchesAllowed(relative, RESEARCH_FILES)) block(`researcher는 projects/<작업명>/research/ 아래만 쓸 수 있다 (${target}). 결과물은 executor가 쓴다.`);
  } else if (relative !== null) {
    if (input.agent_id) block(`${role ?? "이 서브에이전트"}는 관제탑 파일을 쓸 수 없다 (${target}). ${WRITERS}`);
    if (!matchesAllowed(relative, LEAD_FILES)) block(`팀장은 SPEC, HANDOFF, me/ 파일만 쓸 수 있다 (${target}). ${WRITERS}`);
  }
}

function preTool(input) {
  const tool = input.tool_name, role = input.agent_type;
  if (tool === "Agent" || tool === "Task") {
    if (input.tool_input.subagent_type === "executor") delegate(input);
  } else if (tool === "SendMessage") {
    resume(input);
  } else if (EDIT_TOOLS.includes(tool)) {
    const file = tool === "NotebookEdit" ? input.tool_input.notebook_path : input.tool_input.file_path;
    edit(input, real(file, input.cwd ?? root));
  } else if (tool === "Bash" || tool === "PowerShell") {
    const command = input.tool_input.command, folded = command.toLowerCase();
    if (["approvals.jsonl", "dispatches.jsonl"].some(name => folded.includes(name)) || folded.includes("guard.mjs") && folded.includes("userpromptsubmit")) block("승인·위임 기록은 셸로 다룰 수 없다.");
    if (command.includes("승인") && command.split("\n").some(line => NESTED_PROMPT.test(line))) block("승인이 담긴 프롬프트로 중첩 claude 세션을 실행할 수 없다.");
    if (!READ_ONLY.includes(role)) return;
    if (tool === "PowerShell") block(`${role}는 PowerShell을 쓸 수 없다.`);
    readOnly(command);
  }
}

const note = text => process.stderr.write(`[guard] ${String(text).replace(/\s*[\r\n]+\s*/g, " ")}\n`);

async function main() {
  if (process.env.AGENTS_GUARD === "off") return;
  let input;
  try {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!input || typeof input !== "object") throw new Error();
  } catch {
    return note("stdin JSON을 읽지 못했다.");
  }
  try {
    if (input.hook_event_name === "UserPromptSubmit") approve(input);
    else if (input.hook_event_name === "PreToolUse") preTool(input);
  } catch (error) {
    const delegation = ["Agent", "Task"].includes(input.tool_name) && input.tool_input?.subagent_type === "executor";
    const guarded = input.hook_event_name === "PreToolUse" && input.tool_name !== "SendMessage" && (delegation || GUARDED.includes(input.agent_type));
    const known = error instanceof Blocked;
    note(known ? error.message : `내부 오류: ${error.message}`);
    if (known || guarded) process.exitCode = 2;
  }
}

await main();
