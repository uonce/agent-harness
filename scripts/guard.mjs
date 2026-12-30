import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { uninstalled } from "./commit-check.mjs";
import { record, snapshot } from "./review.mjs";
import { baseDir, matchesAllowed, parseMarker, readSpec, validTask } from "./spec.mjs";

const root = path.resolve(process.argv[2] ?? path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const runtime = path.join(root, ".runtime");
const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];
const READ_ONLY = ["reviewer", "deep-analyst"];
const GUARDED = ["executor", "researcher", ...READ_ONLY];
const READERS = ["cat", "head", "tail", "ls", "wc", "grep"];
const GIT_READERS = ["status", "diff", "log", "show", "rev-parse", "ls-files", "blame"];
const CLAUDE_NAME = String.raw`[Cc][Ll][Aa][Uu][Dd][Ee](?:\.[Ee][Xx][Ee]|\.[Cc][Mm][Dd])?(?![\w.-]|[\\/][^\s"'])`;
const PACKAGE_NAME = String.raw`@anthropic-ai/claude-code(?:@[\w.^~-]+)?(?![\w.\\/-])`;
const PROMPT_FLAG = String.raw`(?<![\w-])(?:-p|--print)(?![\w-])`;
const SAME_COMMAND = String.raw`(?:["']|(?!["']))(?:"(?:\\.|[^"\\])*"|'[^']*'|\d?>&\d|[^;&|"'])*?["']?`;
const NESTED_PROMPTS = [
  new RegExp(String.raw`(?<![\w.\\/-])${CLAUDE_NAME}.*${PROMPT_FLAG}`),
  new RegExp(String.raw`(?:(?<=[\\/])${CLAUDE_NAME}|${PACKAGE_NAME})${SAME_COMMAND}${PROMPT_FLAG}`),
];
const GIT_NAMES = ["git", "git.exe", "git.cmd"];
const GIT_VALUE_OPTIONS = ["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env", "--super-prefix", "--attr-source"];
const COMMIT_VALUE_OPTIONS = ["--message", "--file", "--reuse-message", "--reedit-message", "--template", "--author", "--date", "--fixup", "--squash", "--trailer", "--cleanup", "--pathspec-from-file"];
const MERGE_VALUE_OPTIONS = ["--message", "--file", "--strategy", "--strategy-option", "--into-name", "--cleanup"];
const CONFIG_VALUE_OPTIONS =["-f", "--file", "--blob", "--type", "--default", "--comment", "--value"];
const CONFIG_VERBS = ["set", "unset", "rename-section", "remove-section", "edit"];
const HOOKS_KEY = /^core\.hookspath(?:=|$)/i;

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
  const first = input.prompt.trim().split(/\r?\n/)[0].trim();
  const skipped = /^평가 생략 (\S+)$/.exec(first);
  if (skipped) return skip(skipped[1]);
  const found = /^승인 (취소 )?(\S+)$/.exec(first);
  if (!found) return;
  const [, cancel, task] = found, spec = readSpec(root, task);
  if (!spec) return void console.log(`[guard] 작업 '${task}'의 SPEC.md가 없어 기록하지 않았다.`);
  append("approvals.jsonl", { ts: Date.now(), session: input.session_id, task, hash: cancel ? null : spec.hash });
  console.log(cancel ? `[guard] '${task}' 승인을 취소했다.` : `[guard] '${task}' 승인을 기록했다 (${spec.hash.slice(0, 8)}).`);
}

function skip(task) {
  try {
    const now = snapshot(root, task);
    if (!now.list.length) return void console.log(`[guard] '${task}'에 바뀐 파일이 없어 기록하지 않았다.`);
    record(root, task, now.files, "skip");
    console.log(`[guard] '${task}'의 지금 내용은 평가 없이 커밋할 수 있게 기록했다. 뒤에 고치면 통하지 않는다: ${now.list.join(", ")}`);
  } catch (error) {
    console.log(`[guard] 평가 생략을 기록하지 못했다: ${error.message}`);
  }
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

const basename = word => word.split(/[\\/]/).pop().toLowerCase();

function commandLines(text, powershell) {
  const found = [];
  const escape = powershell ? "`" : "\\";
  let at = 0;
  const scan = closer => {
    let words = [], word = null, redirect = false, depth = 0, heredocs = [];
    const add = part => { word = (word ?? "") + part; };
    const endWord = () => {
      if (word === null) return;
      if (redirect) redirect = false;
      else words.push(word);
      word = null;
    };
    const endSegment = () => {
      endWord();
      if (words.length) found.push(words);
      words = [];
      redirect = false;
    };
    const substitution = () => {
      const start = at;
      at += 2;
      scan(")");
      add(text.slice(start, at + 1));
    };
    const backticks = () => {
      let end = at + 1;
      while (end < text.length && text[end] !== "`") end += text[end] === "\\" ? 2 : 1;
      found.push(...commandLines(text.slice(at + 1, end).replace(/\\`/g, "`"), false));
      add(text.slice(at, end + 1));
      at = end;
    };
    const quoted = () => {
      add("");
      for (at++; at < text.length && text[at] !== '"'; at++) {
        const c = text[at], next = text[at + 1];
        if (c === escape && next !== undefined && (powershell || '"\\$`\r\n'.includes(next))) {
          if (next !== "\r" && next !== "\n") add(next);
          at++;
        } else if (c === "$" && next === "(") substitution();
        else if (c === "`" && !powershell) backticks();
        else add(c);
      }
    };
    const bodies = () => {
      for (const { delimiter, tabs, shell } of heredocs) {
        const body = [];
        while (at + 1 < text.length) {
          const end = text.indexOf("\n", at + 1);
          const line = text.slice(at + 1, end < 0 ? text.length : end).replace(/\r$/, "");
          at = end < 0 ? text.length - 1 : end;
          if ((tabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
          body.push(line);
        }
        if (shell) found.push(...commandLines(body.join("\n"), false));
      }
      heredocs = [];
    };
    for (; at < text.length; at++) {
      const c = text[at], next = text[at + 1];
      const here = powershell && c === "@" && (next === "'" || next === '"') && /^@['"][ \t]*\r?\n/.exec(text.slice(at, at + 80));
      const heredoc = !powershell && c === "<" && next === "<" && /^<<(-?)[ \t]*\\?(['"]?)([A-Za-z_][\w.-]*)\2/.exec(text.slice(at, at + 200));
      if (here) {
        const end = text.indexOf(`\n${next}@`, at + 2);
        add(text.slice(at + here[0].length, end < 0 ? text.length : end));
        at = end < 0 ? text.length : end + 2;
      } else if (c === "'") {
        const end = text.indexOf("'", at + 1);
        add(text.slice(at + 1, end < 0 ? text.length : end));
        at = end < 0 ? text.length : end;
      } else if (c === '"') quoted();
      else if (c === escape) {
        if (next === "\r" && text[at + 2] === "\n") at += 2;
        else {
          if (next !== "\n" && next !== undefined) add(next);
          at++;
        }
      } else if (c === "$" && next === "(") substitution();
      else if (c === "`") backticks();
      else if (c === "#" && word === null) {
        const end = text.indexOf("\n", at);
        at = (end < 0 ? text.length : end) - 1;
      } else if (c === " " || c === "\t" || c === "\r") endWord();
      else if (c === "\n") {
        endSegment();
        bodies();
      } else if (heredoc) {
        endWord();
        heredocs.push({ delimiter: heredoc[3], tabs: heredoc[1] === "-", shell: words.some(other => /^(bash|sh|zsh|dash)(\.exe)?$/.test(basename(other))) });
        at += heredoc[0].length - 1;
      } else if (c === "<" || c === ">" || c === "&" && next === ">") {
        if (word !== null && /^(\d|\*)$/.test(word)) word = null;
        else endWord();
        while ("<>&|".includes(text[at + 1] || " ")) at++;
        redirect = true;
      } else if (c === "(") {
        endSegment();
        depth++;
      } else if (c === ")") {
        endSegment();
        if (depth) depth--;
        else if (closer === ")") return;
      } else if (c === ";" || c === "|" || c === "&") endSegment();
      else add(c);
    }
    endSegment();
    bodies();
  };
  scan(null);
  return found.flatMap(words => [words, ...innerLines(words)]);
}

function innerLines(words) {
  return words.flatMap((word, index) => {
    const name = basename(word).replace(/\.exe$/, ""), rest = words.slice(index + 1);
    const after = pattern => {
      const found = rest.findIndex(other => pattern.test(other));
      return found < 0 ? null : rest.slice(found + 1);
    };
    if (["bash", "sh", "zsh", "dash"].includes(name)) {
      const script = after(/^-[a-z]*c$/)?.[0];
      return script ? commandLines(script, false) : [];
    }
    const inner = ["powershell", "pwsh"].includes(name) ? after(/^-c(o(m(m(a(nd?)?)?)?)?)?$/i)
      : name === "cmd" ? after(/^\/\/?[ck]$/i)
      : ["eval", "iex", "invoke-expression"].includes(name) ? rest : null;
    return inner?.length ? commandLines(inner.join(" "), name !== "eval") : [];
  });
}

function reviewCommand(command, cwd) {
  const lines = segments(command);
  if (lines.length !== 1) return false;
  const [program, script, action, task, value, ...rest] = lines[0];
  if (program !== "node" || !script || basename(script) !== "review.mjs" || !validTask(task) || rest.length) return false;
  if (!(action === "start" && value === undefined || action === "pass" && /^[0-9a-f]{64}$/.test(value ?? ""))) return false;
  return path.relative(real(path.join(root, "scripts", "review.mjs"), root), real(script, cwd)) === "";
}

function recordsPass(words) {
  const at = words.findIndex(word => basename(word) === "review.mjs");
  return at > 0 && words[at + 1] === "pass" && words.slice(0, at).some(word => /^node(\.exe)?$/.test(basename(word)));
}

function skipsVerify(args) {
  for (let i = 0; i < args.length && args[i] !== "--"; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      if (arg.length >= "--no-veri".length && "--no-verify".startsWith(arg)) return true;
      if (arg.length > 2 && COMMIT_VALUE_OPTIONS.some(option => option.startsWith(arg))) i++;
    } else if (arg.startsWith("-")) {
      for (let at = 1; at < arg.length; at++) {
        if (arg[at] === "n") return true;
        if ("mFcCt".includes(arg[at]) && at === arg.length - 1) i++;
        if ("mFcCtSu".includes(arg[at])) break;
      }
    }
  }
  return false;
}

function changesHooksPath(args) {
  const flags = [], values = [];
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith("-")) values.push(args[i]);
    else {
      flags.push(args[i]);
      if (CONFIG_VALUE_OPTIONS.includes(args[i])) i++;
    }
  }
  if (flags.some(flag => /^(--get(-all|-regexp|-urlmatch)?|--list|-l)$/.test(flag)) || ["get", "list"].includes(values[0])) return false;
  const verb = CONFIG_VERBS.includes(values[0]) ? values.shift() : null;
  if (/-section$/.test(verb) || flags.some(flag => /^--(remove|rename)-section$/.test(flag))) return values[0]?.toLowerCase() === "core";
  if (!/^core\.hookspath$/i.test(values[0] ?? "")) return false;
  return values.length > 1 || verb === "set" || verb === "unset" || flags.some(flag => /^--(unset|unset-all|add|replace-all)$/.test(flag));
}

function setsGitConfig(words) {
  if (/^\$\{?env:(GIT_CONFIG|GITHEAD_)/i.test(words[0])) return words.length > 1 || words[0].includes("=");
  if (["set-item", "si", "new-item", "ni"].includes(words[0].toLowerCase())) return words.some(word => /^env:[\\/]?(GIT_CONFIG|GITHEAD_)/i.test(word));
  for (const word of words) {
    if (/^(GIT_CONFIG|GITHEAD_)\w*=/i.test(word)) return true;
    if (!/^(\w+=.*|export|env|set|declare|typeset|-.*)$/s.test(word)) return false;
  }
  return false;
}

function mergeOptions(args) {
  const found = [];
  for (let i = 0; i < args.length && args[i] !== "--"; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      found.push(arg);
      if (arg.length > 2 && MERGE_VALUE_OPTIONS.some(option => option.startsWith(arg))) i++;
    } else if (arg.startsWith("-")) {
      for (let at = 1; at < arg.length; at++) {
        if ("mFsXo".includes(arg[at]) && at === arg.length - 1) i++;
        if ("mFsXoSr".includes(arg[at])) break;
      }
    }
  }
  return found;
}

function guardCommit(command, powershell) {
  let commits = false, environment = false;
  for (const words of commandLines(command, powershell)) {
    environment ||= setsGitConfig(words);
    words.forEach((word, index) => {
      if (!GIT_NAMES.includes(basename(word))) return;
      let at = index + 1;
      for (; words[at]?.startsWith("-"); at += GIT_VALUE_OPTIONS.includes(words[at]) ? 2 : 1) {
        const option = words[at];
        const key = option === "-c" || option === "--config-env" ? words[at + 1] : option.startsWith("--config-env=") ? option.slice(13) : "";
        if (HOOKS_KEY.test(key ?? "")) block("core.hooksPath는 바꿀 수 없다.");
      }
      const args = words.slice(at + 1);
      if (words[at] === "config" && changesHooksPath(args)) block("core.hooksPath는 바꿀 수 없다.");
      if (words[at] === "merge" || words[at] === "pull") {
        const options = mergeOptions(args);
        if (options.some(option => option.length >= "--no-veri".length && "--no-verify".startsWith(option))) block("git merge와 git pull의 --no-verify는 쓸 수 없다. 테스트를 통과해야 커밋한다.");
        if (words[at] === "pull" || !options.some(option => option === "--abort" || option === "--quit")) commits = true;
        return;
      }
      if (words[at] !== "commit") return;
      commits = true;
      if (skipsVerify(args)) block("git commit의 --no-verify와 -n은 쓸 수 없다. 테스트를 통과해야 커밋한다.");
    });
  }
  if (!commits) return;
  if (environment) block("GIT_CONFIG나 GITHEAD_ 환경 변수를 바꾸고 커밋할 수 없다.");
  let missing;
  try { missing = uninstalled(root); }
  catch (error) { block(`커밋 훅 설치를 확인하지 못했다: ${error.message}`); }
  if (missing.length) block(`커밋 훅이 설치되지 않은 저장소가 있다: ${missing.join(", ")}. 먼저 'node scripts/commit-check.mjs install'을 실행한다.`);
}

const PROTECTED = /^(scripts|\.githooks)(\/|$)|^(config\.json|\.claude\/settings(\.local)?\.json)$|(^|\/)\.git(\/|$)|:/i;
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
    if (PROTECTED.test(relative.replaceAll("\\", "/"))) block(`하네스의 검사 장치는 직접 고칠 수 없다 (${target}). 승인받은 명세의 스텝으로 executor에게 맡긴다.`);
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
    if (["approvals.jsonl", "dispatches.jsonl", "reviews.jsonl"].some(name => folded.includes(name)) || folded.includes("guard.mjs") && folded.includes("userpromptsubmit")) block("승인·위임·평가 기록은 셸로 다룰 수 없다.");
    if ((command.includes("승인") || command.includes("평가 생략")) && command.split("\n").some(line => NESTED_PROMPTS.some(pattern => pattern.test(line)))) block("승인이나 평가 생략이 담긴 프롬프트로 중첩 claude 세션을 실행할 수 없다.");
    if (role !== "reviewer" && commandLines(command, tool === "PowerShell").some(recordsPass)) block("평가 통과 기록은 reviewer만 남긴다. 평가를 reviewer에게 맡긴다.");
    guardCommit(command, tool === "PowerShell");
    if (!READ_ONLY.includes(role)) return;
    if (tool === "PowerShell") block(`${role}는 PowerShell을 쓸 수 없다.`);
    if (role === "reviewer" && reviewCommand(command, input.cwd ?? root)) return;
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
