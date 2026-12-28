import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { baseDir, matchesAllowed, readSpec, validTask } from "./spec.mjs";

const scripts = path.dirname(fileURLToPath(import.meta.url));
const windows = process.platform === "win32";
const TAIL_LINES = 15;

function fail(message) {
  throw new Error(message);
}

function git(base, ...args) {
  return execFileSync("git", ["-C", base, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

function realFolder(target) {
  const real = fs.realpathSync.native(target);
  return windows ? real.toLowerCase() : real;
}

function isRepositoryRoot(base) {
  try { return realFolder(git(base, "rev-parse", "--show-toplevel").trim()) === realFolder(base); }
  catch { return false; }
}

function findBash() {
  if (!windows) return "bash";
  if (process.env.CLAUDE_CODE_GIT_BASH_PATH) return process.env.CLAUDE_CODE_GIT_BASH_PATH;
  const found = path.resolve(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "../../../bin/bash.exe");
  return fs.existsSync(found) ? found : fail(`Git bash를 찾을 수 없음: ${found}`);
}

function timeoutSeconds(root) {
  let text;
  try { text = fs.readFileSync(path.join(root, "config.json"), "utf8"); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    return 600;
  }
  return Number(JSON.parse(text).timeouts_sec?.execute) || 600;
}

function groupMembers(bash, group) {
  const listing = spawnSync(bash, ["-c", "ps -e"], { encoding: "utf8", windowsHide: true, timeout: 10000 }).stdout ?? "";
  const rows = listing.split("\n").flatMap(line => {
    const [pid, parent, pgid, winpid] = line.replace(/^[A-Z]?\s+/, "").trim().split(/\s+/).map(Number);
    return winpid ? [{ pid, parent, pgid, winpid }] : [];
  });
  const members = new Set(rows.filter(row => row.pgid === group));
  for (const member of members) rows.filter(row => row.parent === member.pid).forEach(row => members.add(row));
  return [...members].map(row => row.winpid);
}

function killTree(bash, pid, group) {
  if (!windows) {
    try { process.kill(-pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
    return;
  }
  const members = group ? groupMembers(bash, group) : [];
  for (const target of [pid, ...members]) spawnSync("taskkill", ["/PID", String(target), "/T", "/F"], { stdio: "ignore", windowsHide: true });
}

function execute(bash, command, cwd, limit) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const report = windows ? "read -r pgid < /proc/$$/pgid; echo $pgid; unset pgid\n" : "";
    const child = spawn(bash, ["-c", `exec 2>&1\n${report}set -eo pipefail\n${command}`], { cwd, stdio: ["ignore", "pipe", "pipe"], detached: !windows, windowsHide: true });
    let output = Buffer.alloc(0), head = Buffer.alloc(0), group = windows ? null : child.pid, timedOut = false, grace;
    const keep = data => { output = Buffer.concat([output, data]).subarray(-65536); };
    child.stdout.on("data", data => {
      if (group !== null) return keep(data);
      head = Buffer.concat([head, data]);
      const end = head.indexOf(10);
      if (end < 0) return;
      group = Number(head.subarray(0, end).toString()) || 0;
      keep(head.subarray(end + 1));
    });
    child.stderr.on("data", keep);
    const timer = setTimeout(() => { timedOut = true; killTree(bash, child.pid, group); }, limit);
    child.on("error", error => { clearTimeout(timer); reject(error); });
    child.on("exit", () => {
      clearTimeout(timer);
      grace = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, 2000);
    });
    child.on("close", code => {
      clearTimeout(grace);
      resolve({
        code: timedOut ? null : code ?? 1,
        ms: Date.now() - started,
        tail: output.toString("utf8").replace(/\r?\n$/, "").split("\n").slice(-TAIL_LINES).join("\n"),
      });
    });
  });
}

function changedFiles(base) {
  const fields = git(base, "status", "--porcelain", "-z", "-uall").split("\0");
  const files = [];
  for (let i = 0; i < fields.length; i++) {
    if (!fields[i]) continue;
    const state = fields[i].slice(0, 2);
    files.push(fields[i].slice(3));
    if (/[RC]/.test(state)) {
      i++;
      if (state.includes("R")) files.push(fields[i]);
    }
  }
  return files;
}

function append(runtime, event) {
  fs.mkdirSync(runtime, { recursive: true });
  for (let attempt = 1; ; attempt++) {
    try { return fs.appendFileSync(path.join(runtime, "events.jsonl"), JSON.stringify(event) + "\n"); }
    catch (error) {
      if (attempt >= 40 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

async function verify(args) {
  if (args.length < 2 || args.length > 3) fail("사용법: node verify.mjs <작업명> <스텝 번호> [관제탑 루트]");
  const [work, number] = args;
  if (!validTask(work)) fail(`작업명 오류: ${work}`);
  if (!/^\d+$/.test(number)) fail(`스텝 번호 오류: ${number}`);
  const root = path.resolve(args[2] ?? path.join(scripts, ".."));
  const spec = readSpec(root, work) ?? fail(`SPEC 없음: ${work}`);
  const errors = [...spec.errors, ...spec.steps.flatMap(step => step.errors)];
  if (errors.length) fail(`SPEC 형식 오류: ${errors.join(", ")}`);
  const step = spec.steps.find(found => found.number === Number(number)) ?? fail(`스텝 없음: ${number}`);
  if (!step.commands.length) fail(`실행할 완료 체크 명령 없음: 스텝 ${number}`);
  const base = baseDir(root, work);
  if (!isRepositoryRoot(base)) fail(`기준 폴더가 git 저장소의 루트가 아님: ${base}`);

  const bash = findBash();
  const limit = timeoutSeconds(root) * 1000;
  const commands = [];
  for (const command of step.commands) {
    console.log(`$ ${command}`);
    const { code, ms, tail } = await execute(bash, command, root, limit);
    if (tail) console.log(tail);
    console.log(`-> ${code === null ? "시간 초과" : `exit ${code}`} (${ms}ms)`);
    commands.push({ command, code, ms });
  }

  const folder = path.relative(base, path.join(root, "projects", work));
  const allowed = [...spec.steps.flatMap(found => found.files), ...["SPEC.md", "HANDOFF.md"].map(name => path.join(folder, name))];
  const outside = changedFiles(base).filter(file => !matchesAllowed(file, allowed));
  if (outside.length) console.log(`범위 밖 파일:\n${outside.join("\n")}`);

  const passed = !outside.length && commands.every(result => result.code === 0);
  const runtime = path.join(root, ".runtime");
  append(runtime, { ts: Date.now(), event: "Verify", work, step: step.number, status: passed ? "pass" : "fail", commands, outside });
  const published = spawnSync(process.execPath, [path.join(scripts, "agent-status.mjs"), "--publish", runtime], { encoding: "utf8" });
  if (published.stderr) process.stderr.write(published.stderr);
  console.log(passed ? "VERIFY_PASS" : "VERIFY_FAIL");
  process.exitCode = passed ? 0 : 1;
}

try {
  await verify(process.argv.slice(2));
} catch (error) {
  console.error(`verify: ${String(error?.message).replace(/\s+/g, " ")}`);
  process.exitCode = 2;
}
