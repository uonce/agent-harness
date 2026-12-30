import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { baseDir, validTask } from "./spec.mjs";

const self = fileURLToPath(import.meta.url);
const tower = path.resolve(path.dirname(self), "..");
const REDIRECTS = /^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY)$/i;

function git(dir, args, { env = process.env, input } = {}) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env, input, stdio: ["pipe", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

export function headOf(dir, env) {
  try { return git(dir, ["rev-parse", "-q", "--verify", "HEAD"], { env }).trim(); }
  catch (error) {
    if (error.status !== 1) throw error;
    return git(dir, ["hash-object", "-t", "tree", "--stdin"], { env, input: "" }).trim();
  }
}

export function indexChanges(dir, base, env) {
  const fields = git(dir, ["diff-index", "--cached", "--raw", "-z", "--no-renames", "--no-abbrev", "--ignore-submodules=none", base, "--"], { env }).split("\0");
  const found = [];
  for (let i = 0; fields[i]; i += 2) {
    const [oldMode, newMode, oldId, newId, status] = fields[i].slice(1).split(" ");
    const before = status === "A" ? "none" : `${oldMode} ${oldId}`;
    found.push([fields[i + 1], `${before}>${status === "D" ? "deleted" : `${newMode} ${newId}`}`]);
  }
  return Object.fromEntries(found);
}

function workingChanges(dir) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !REDIRECTS.test(key)));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "review-"));
  try {
    const index = path.resolve(dir, git(dir, ["rev-parse", "--git-path", "index"], { env }).trim());
    const copy = path.join(temp, "index");
    if (fs.existsSync(index)) {
      const written = new Date(Math.floor(fs.statSync(index).mtimeMs / 1000) * 1000);
      fs.copyFileSync(index, copy);
      fs.utimesSync(copy, written, written);
    }
    const own = { ...env, GIT_INDEX_FILE: copy };
    git(dir, ["add", "-A"], { env: own });
    return indexChanges(dir, headOf(dir, own), own);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

export function reviews(root) {
  let text;
  try { text = fs.readFileSync(path.join(root, ".runtime", "reviews.jsonl"), "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return text.split("\n").filter(line => line.trim()).map(line => JSON.parse(line));
}

export function snapshot(root, task) {
  if (!validTask(task)) throw new Error(`작업명이 올바르지 않다: ${task}`);
  const dir = baseDir(root, task);
  if (!fs.existsSync(path.join(dir, ".git"))) throw new Error(`'${task}'는 git 저장소가 아니라서 평가를 기록하지 않는다 (${dir}).`);
  const files = workingChanges(dir);
  const names = Object.keys(files).sort();
  const value = createHash("sha256").update(JSON.stringify(names.map(name => [name, files[name]]))).digest("hex");
  const list = names.map(name => files[name].endsWith(">deleted") ? `${name} (삭제)` : name);
  return { files, value, list };
}

export function record(root, task, files, kind) {
  const runtime = path.join(root, ".runtime");
  fs.mkdirSync(runtime, { recursive: true });
  fs.appendFileSync(path.join(runtime, "reviews.jsonl"), `${JSON.stringify({ ts: Date.now(), task, repo: task, files, kind })}\n`);
}

function main([action, task, value, ...rest]) {
  const usage = "사용법: node scripts/review.mjs start <작업명> 또는 pass <작업명> <값>";
  if (!(action === "start" && task && value === undefined || action === "pass" && value && !rest.length)) throw new Error(usage);
  const now = snapshot(tower, task);
  if (!now.list.length) {
    console.log(`[review] '${task}'에 바뀐 파일이 없어 기록할 것이 없다.`);
    if (action === "pass") process.exitCode = 1;
    return;
  }
  if (action === "start") {
    console.log(`[review] '${task}' 평가 대상 ${now.list.length}개\n${now.list.map(name => `  ${name}`).join("\n")}\n평가 값: ${now.value}`);
    return;
  }
  if (value !== now.value) throw new Error("start 뒤에 내용이 바뀌었거나 값이 틀렸다. 기록하지 않았다. start부터 다시 하고 바뀐 내용을 평가한다.");
  record(tower, task, now.files, "review");
  console.log(`[review] '${task}' 통과를 기록했다 (파일 ${now.list.length}개).`);
}

const resolved = file => {
  const found = fs.realpathSync.native(file);
  return process.platform === "win32" ? found.toLowerCase() : found;
};

if (process.argv[1] && fs.existsSync(process.argv[1]) && resolved(process.argv[1]) === resolved(self)) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(`[review] ${error.message}`);
    process.exitCode = 1;
  }
}
