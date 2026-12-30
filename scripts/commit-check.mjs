import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { headOf, indexChanges, reviews } from "./review.mjs";

const self = fileURLToPath(import.meta.url);
const tower = path.resolve(path.dirname(self), "..");
const windows = process.platform === "win32";
const HOOKS = ".githooks";
const HOOK_FILES = ["pre-commit", "pre-merge-commit"].map(name => `${HOOKS}/${name}`);

function git(dir, ...args) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

function optional(dir, ...args) {
  try { return git(dir, ...args).replace(/\r?\n$/, ""); }
  catch (error) {
    if (error.status === 1) return null;
    throw error;
  }
}

function real(dir) {
  const found = fs.realpathSync.native(dir);
  return windows ? found.toLowerCase() : found;
}

function read(file) {
  try { return fs.readFileSync(file, "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function repositories(root) {
  let names = [];
  try { names = fs.readdirSync(path.join(root, "projects")); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return [["harness", root], ...names.map(name => [name, path.join(root, "projects", name)])]
    .filter(([, dir]) => fs.existsSync(path.join(dir, ".git")));
}

const hooksPath = dir => optional(dir, "config", "--get", "core.hooksPath");
const ours = text => text !== null && text.includes("commit-check.mjs");

export const uninstalled = root => repositories(root)
  .filter(([, dir]) => hooksPath(dir) !== HOOKS || !HOOK_FILES.every(hook => ours(read(path.join(dir, hook)))))
  .map(([name]) => name);

const GIT_HOOK_NAMES = [
  "applypatch-msg", "pre-applypatch", "post-applypatch", "pre-commit", "pre-merge-commit", "prepare-commit-msg", "commit-msg", "post-commit",
  "pre-rebase", "post-checkout", "post-merge", "pre-push", "pre-receive", "update", "proc-receive", "post-receive", "post-update",
  "reference-transaction", "push-to-checkout", "pre-auto-gc", "post-rewrite", "sendemail-validate", "fsmonitor-watchman",
  "p4-changelist", "p4-prepare-changelist", "p4-post-changelist", "p4-pre-submit", "post-index-change",
];

function gitHooks(dir) {
  const folder = path.resolve(dir, git(dir, "rev-parse", "--git-common-dir").trim(), "hooks");
  try { return fs.readdirSync(folder).filter(name => GIT_HOOK_NAMES.includes(name)); }
  catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function install() {
  const script = self.replaceAll("\\", "/").replaceAll("'", "'\\''");
  for (const [name, dir] of repositories(tower)) {
    const refuse = reason => {
      console.log(`'${name}': ${reason} 바꾸지 않았다.`);
      process.exitCode = 1;
    };
    const current = hooksPath(dir);
    if (current !== null && current !== HOOKS) {
      refuse(`core.hooksPath가 이미 '${current}'다.`);
      continue;
    }
    const existing = current === null ? gitHooks(dir) : [];
    if (existing.length) {
      refuse(`.git/hooks에 이미 쓰는 훅이 있다(${existing.join(", ")}). core.hooksPath를 정하면 이 훅이 꺼진다.`);
      continue;
    }
    const own = real(dir) === real(tower);
    const other = HOOK_FILES.find(hook => {
      const text = read(path.join(dir, hook));
      return own ? !ours(text) : text !== null && !ours(text);
    });
    if (other) {
      refuse(own ? `${other}이 없거나 다른 내용이다.` : `${other}이 이미 있다.`);
      continue;
    }
    for (const hook of own ? [] : HOOK_FILES) {
      if (git(dir, "ls-files", "--", hook).trim()) continue;
      const file = path.join(dir, hook);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `#!/bin/sh\nexec node '${script}'\n`, { mode: 0o755 });
      const exclude = path.resolve(dir, git(dir, "rev-parse", "--git-path", "info/exclude").trim());
      const listed = read(exclude) ?? "";
      if (!listed.split(/\r?\n/).includes(`/${hook}`)) {
        fs.mkdirSync(path.dirname(exclude), { recursive: true });
        fs.appendFileSync(exclude, `${listed && !listed.endsWith("\n") ? "\n" : ""}/${hook}\n`);
      }
    }
    git(dir, "config", "core.hooksPath", HOOKS);
    console.log(`'${name}': 커밋 훅을 설치했다.`);
  }
}

function fingerprint(file) {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) return fs.readlinkSync(file);
    return stat.isDirectory() ? "dir" : createHash("sha1").update(fs.readFileSync(file)).digest("hex");
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return "";
    throw error;
  }
}

function inspect(top) {
  const entries = git(top, "--no-optional-locks", "status", "--porcelain", "-z", "-uall", "--no-renames").split("\0").filter(Boolean)
    .map(entry => ({ index: entry[0], tree: entry[1], name: entry.slice(3) }));
  const loose = new Set(entries.filter(entry => entry.tree !== " ").map(entry => entry.name));
  const mixed = entries.filter(entry => !" ?".includes(entry.index) && loose.has(entry.name)).map(entry => entry.name);
  const state = JSON.stringify([
    optional(top, "rev-parse", "-q", "--verify", "HEAD"),
    git(top, "ls-files", "-s", "-z"),
    entries.map(entry => [entry.index, entry.tree, entry.name, fingerprint(path.join(top, entry.name))]),
  ]);
  const untracked = entries.filter(entry => entry.index === "?").map(entry => entry.name);
  return { mixed, untracked, state };
}

function run(command, cwd, limit) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|GITHEAD_)/i.test(key)));
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd, env, shell: true, stdio: ["ignore", "inherit", "inherit"], detached: !windows, windowsHide: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      if (windows) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      else process.kill(-child.pid, "SIGKILL");
    }, limit);
    child.on("error", error => { clearTimeout(timer); reject(error); });
    child.on("exit", code => { clearTimeout(timer); resolve({ code, timedOut }); });
  });
}

function reviewed(top, name) {
  const merging = (read(path.resolve(top, git(top, "rev-parse", "--git-path", "MERGE_HEAD").trim())) ?? "").split(/\r?\n/).filter(Boolean);
  if (!merging.length && Object.keys(process.env).some(key => /^GITHEAD_/i.test(key))) return;
  const files = indexChanges(top, headOf(top));
  const names = merging.reduce((left, parent) => {
    const other = indexChanges(top, parent);
    return left.filter(file => Object.hasOwn(other, file));
  }, Object.keys(files));
  const records = reviews(tower).filter(record => record.repo === name);
  const missing = names.filter(file => !records.some(record => Object.hasOwn(record.files, file) && record.files[file] === files[file]));
  if (missing.length) throw new Error(`평가를 받지 않았거나 평가 뒤에 바뀐 파일이 있다: ${missing.join(", ")}. reviewer에게 평가를 맡긴다(node scripts/review.mjs start ${name}). 평가 없이 커밋할지는 사용자가 '평가 생략 ${name}'을 입력해 정한다.`);
}

async function check() {
  const top = git(".", "rev-parse", "--show-toplevel").trim();
  const found = repositories(tower).find(([, dir]) => real(dir) === real(top));
  const name = found?.[0] ?? path.basename(top);
  const config = JSON.parse(read(path.join(tower, "config.json")) ?? "{}");
  const command = found && Object.hasOwn(config.commit_tests ?? {}, name) ? config.commit_tests[name] : null;
  if (!command) throw new Error(`'${name}' 저장소의 테스트 명령이 없다. ${path.join(tower, "config.json")}의 commit_tests.${name}에 테스트 명령을 정해라.`);
  const listed = Object.hasOwn(config, "commit_review") ? config.commit_review : [];
  if (!Array.isArray(listed)) throw new Error(`${path.join(tower, "config.json")}의 commit_review는 저장소 이름을 담은 배열이어야 한다. 값을 고친다.`);
  const before = inspect(top);
  if (before.mixed.length) throw new Error(`스테이지에 올린 파일에 올리지 않은 수정이 더 있다: ${before.mixed.join(", ")}`);
  if (before.untracked.length) throw new Error(`git에 올리지 않았거나 이번 커밋에 넣지 않은 새 파일이 있다: ${before.untracked.join(", ")}. 커밋에 넣거나 .gitignore에 적는다.`);
  if (listed.includes(name)) reviewed(top, name);
  const seconds = Number(config.timeouts_sec?.execute) || 600;
  const { code, timedOut } = await run(command, top, seconds * 1000);
  if (timedOut) throw new Error(`테스트가 ${seconds}초를 넘었다: ${command}`);
  if (code !== 0) throw new Error(`테스트가 실패했다 (exit ${code}): ${command}`);
  if (inspect(top).state !== before.state) throw new Error("테스트를 돌리는 동안 파일이 바뀌었다. 다시 커밋한다.");
}

async function main(args) {
  if (!args.length) return check();
  if (args.length === 1 && args[0] === "install") return install();
  throw new Error("사용법: node scripts/commit-check.mjs [install]");
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && real(process.argv[1]) === real(self)) {
  try { await main(process.argv.slice(2)); }
  catch (error) {
    console.error(`[commit-check] 커밋을 막았다. ${error.message}`);
    process.exitCode = 1;
  }
}
