import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { baseDir, matchesAllowed } from "./spec.mjs";

const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const runtime = path.join(root, ".runtime");
const store = path.join(runtime, "lint");
const SHELLS = ["Bash", "PowerShell"];
const LEAD_FILES = ["projects/*/SPEC*.md", "projects/*/HANDOFF*.md", "me/**/*"];
const RESEARCH_FILES = ["projects/*/research/**/*"];
const SAFE_ID = /^[\w-]+$/;

const note = text => process.stderr.write(`[lint] ${String(text).replace(/\s*[\r\n]+\s*/g, " ")}\n`);

function git(dir, args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile("git", ["-C", dir, "--no-optional-locks", ...args], { encoding: "buffer", maxBuffer: 256 * 1024 * 1024, windowsHide: true },
      (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

function digest(data) {
  const text = data.toString("latin1");
  return createHash("sha1").update(data.includes(0) ? text : text.replaceAll("\r\n", "\n"), "latin1").digest("hex");
}

function content(file) {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) return digest(Buffer.from(fs.readlinkSync(file)));
    return stat.isDirectory() ? "dir" : digest(fs.readFileSync(file));
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
}

function projects() {
  try { return fs.readdirSync(path.join(root, "projects")); }
  catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function repository(prefix) {
  const dir = path.join(root, prefix);
  const fields = (await git(dir, ["status", "--porcelain=v2", "--branch", "-z", "-uall", "--no-renames"])).toString("utf8").split("\0");
  let head = null;
  const files = {};
  for (const field of fields) {
    if (field.startsWith("# branch.oid ")) head = field.endsWith("(initial)") ? null : field.slice(13);
    const skip = { 1: 8, u: 10, "?": 1 }[field[0]];
    if (!skip) continue;
    const name = field.split(" ").slice(skip).join(" ");
    files[name] = content(path.join(dir, name));
  }
  return [prefix, { head, files }];
}

async function snapshot() {
  const ts = Date.now();
  const prefixes = ["", ...projects().map(name => `projects/${name}/`)].filter(prefix => fs.existsSync(path.join(root, prefix, ".git")));
  return { ts, repos: Object.fromEntries(await Promise.all(prefixes.map(repository))) };
}

async function between(dir, from, to) {
  if (!from && !to) return [];
  const args = from && to ? ["diff", "--name-only", "--no-renames", "-z", from, to] : ["ls-tree", "-r", "--name-only", "-z", from ?? to];
  return (await git(dir, args)).toString("utf8").split("\0").filter(Boolean);
}

async function committed(dir, head, names) {
  if (!head || !names.length) return names.map(() => null);
  const output = await git(dir, ["cat-file", "--batch"], names.map(name => `${head}:${name}\n`).join(""));
  let at = 0;
  return names.map(() => {
    const end = output.indexOf(10, at);
    const line = output.subarray(at, end).toString("utf8");
    at = end + 1;
    if (line.endsWith(" missing")) return null;
    const [, type, size] = line.split(" ");
    const data = output.subarray(at, at + Number(size));
    at += Number(size) + 1;
    return type === "blob" ? digest(data) : "dir";
  });
}

async function changes(before, after) {
  const found = await Promise.all(Object.entries(after.repos).map(async ([prefix, now]) => {
    const dir = path.join(root, prefix);
    const known = Object.hasOwn(before.repos, prefix);
    const old = known ? before.repos[prefix] : { head: null, files: {} };
    const names = new Set([...Object.keys(old.files), ...Object.keys(now.files)]);
    if (known && old.head !== now.head) for (const name of await between(dir, old.head, now.head)) names.add(name);
    const pending = [...names].filter(name => !matchesAllowed(prefix + name, LEAD_FILES))
      .map(name => ({ name, current: content(path.join(dir, name)) }))
      .filter(({ name, current }) => !Object.hasOwn(old.files, name) || old.files[name] !== current);
    const originals = await committed(dir, old.head, pending.map(file => file.name));
    return pending.filter(({ name, current }, index) => {
      const prior = Object.hasOwn(old.files, name) ? old.files[name] : originals[index];
      return current !== prior && current !== originals[index];
    }).map(file => prefix + file.name);
  }));
  return found.flat().sort();
}

function lines(name) {
  try { return fs.readFileSync(path.join(runtime, name), "utf8").split("\n").filter(line => line.trim()); }
  catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

const records = name => lines(name).map(line => JSON.parse(line));

const outsideResearch = files => files.filter(file => !matchesAllowed(file, RESEARCH_FILES));

const dispatched = () => records("dispatches.jsonl").filter(record => Array.isArray(record.files));

const covers = (record, file) => matchesAllowed(path.relative(baseDir(root, record.task), path.join(root, file)), record.files);

function violation(files, reason, accepts) {
  const pending = outsideResearch(files);
  if (!pending.length) return null;
  const dispatches = dispatched();
  const outside = pending.filter(file => !dispatches.some(record => accepts(record, file) && covers(record, file)));
  return outside.length ? `${reason}: ${outside.join(", ")}` : null;
}

function load(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function save(file, state) {
  fs.mkdirSync(store, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state));
}

function halts(transcript) {
  const found = new Map();
  if (!transcript) return found;
  let text;
  try { text = fs.readFileSync(transcript, "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return found;
    throw error;
  }
  for (const line of text.split("\n")) {
    if (!line.includes("Successfully stopped task")) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const result = row.toolUseResult;
    if (row.type === "user" && result?.task_type === "local_agent" && String(result.message).startsWith("Successfully stopped task")) found.set(result.task_id, Date.parse(row.timestamp));
  }
  return found;
}

function ran(input, role, since) {
  const latest = new Map(), found = new Set();
  for (const line of lines("events.jsonl")) {
    if (!line.includes("\"Subagent")) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (!["SubagentStart", "SubagentStop"].includes(event.event) || event.session !== input.session_id) continue;
    if (event.role === role && event.ts >= since) found.add(event.id);
    latest.set(event.id, event);
  }
  const open = [...latest.values()].filter(event => event.event === "SubagentStart" && event.role === role);
  const halted = open.length ? halts(input.transcript_path) : null;
  for (const { id, ts } of open) {
    const at = halted.get(id);
    if (!(at >= ts) || at >= since) found.add(id);
  }
  return [...found];
}

function toolUseOf(input, agent) {
  if (!input.transcript_path || !SAFE_ID.test(agent ?? "")) return null;
  try { return load(path.join(input.transcript_path.replace(/\.jsonl$/, ""), "subagents", `agent-${agent}.meta.json`))?.toolUseId ?? null; }
  catch { return null; }
}

function delegated(input, workers) {
  if (!workers.length) return [];
  const mine = dispatched().filter(record => record.session === input.session_id);
  return workers.flatMap(worker => {
    const toolUse = toolUseOf(input, worker);
    const linked = toolUse ? mine.filter(record => record.tool_use_id === toolUse) : [];
    return linked.length ? linked : mine;
  });
}

async function shell(input) {
  if (!SHELLS.includes(input.tool_name) || input.agent_id) return;
  if (!SAFE_ID.test(input.tool_use_id ?? "")) return note("tool_use_id를 파일 이름에 쓸 수 없다.");
  const file = path.join(store, `shell-${input.session_id}-${input.tool_use_id}.json`);
  if (input.hook_event_name === "PreToolUse") return save(file, await snapshot());
  const before = load(file);
  if (!before) return;
  fs.rmSync(file, { force: true });
  let files = await changes(before, await snapshot());
  if (!files.length) return;
  const excused = delegated(input, ran(input, "executor", before.ts));
  files = files.filter(name => !excused.some(record => covers(record, name)));
  if (ran(input, "researcher", before.ts).length) files = outsideResearch(files);
  if (!files.length) return;
  note(`팀장이 셸로 결과물을 고쳤다: ${files.join(", ")}. 더 고치지 말고 되돌릴지 워커에게 맡길지 정한다.`);
  process.exitCode = 2;
}

async function hook(input) {
  const event = input.hook_event_name;
  const tool = ["PreToolUse", "PostToolUse", "PostToolUseFailure"].includes(event);
  if (!tool && !["UserPromptSubmit", "Stop"].includes(event)) return;
  if (!SAFE_ID.test(input.session_id ?? "")) return note("session_id를 파일 이름에 쓸 수 없다.");
  if (tool) return shell(input);
  const file = path.join(store, `base-${input.session_id}.json`);
  if (event === "UserPromptSubmit") {
    const allow = String(input.prompt ?? "").split(/\r?\n/)[0] === "변경 승인";
    if (allow || !fs.existsSync(file)) save(file, await snapshot());
    if (allow) console.log("[lint] 현재 상태를 새 기준점으로 저장했다.");
    return;
  }
  const before = load(file);
  if (!before) return;
  const found = violation(await changes(before, await snapshot()), "이 세션에서 승인받아 맡긴 파일이 아님", record => record.session === input.session_id);
  if (!found) return fs.rmSync(file, { force: true });
  if (input.stop_hook_active) return;
  note(`승인과 위임 없이 바뀐 파일이 있다. ${found}. 더 고치지 말고 사용자에게 파일을 알린 뒤 승인받을지 되돌릴지 물어라. 그대로 두려면 사용자가 첫 줄에 '변경 승인'을 입력한다.`);
  process.exitCode = 2;
}

async function direct() {
  const now = await snapshot();
  const last = { repos: Object.fromEntries(Object.entries(now.repos).map(([prefix, { head }]) => [prefix, { head, files: {} }])) };
  const committedAt = await Promise.all(Object.entries(now.repos).map(async ([prefix, { head }]) =>
    [prefix, head ? 1000 * Number((await git(path.join(root, prefix), ["show", "-s", "--format=%ct", head])).toString()) : 0]));
  const found = violation(await changes(last, now), "마지막 커밋 뒤에 승인받아 맡긴 파일이 아님",
    (record, file) => record.ts >= committedAt.findLast(([prefix]) => file.startsWith(prefix))[1]);
  console.log(found ? `LINT_FAIL ${found}` : "LINT_OK");
  if (found) process.exitCode = 1;
}

async function main() {
  if (process.env.AGENTS_GUARD === "off") return;
  const chunks = [];
  if (!process.stdin.isTTY) for await (const chunk of process.stdin) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8").trim();
  try {
    if (text) await hook(JSON.parse(text));
    else await direct();
  } catch (error) {
    note(`내부 오류: ${error.message}`);
    if (!text) process.exitCode = 2;
  }
}

await main();
