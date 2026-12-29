import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const STEP = /^### \[([ x?-])\] (\d+)\. (\S.*?) \((execute|review|analyze|lead)\)[ \t]*$/;
const STEP_LIKE = /^###[ \t]*(\[|\d+\.)/;
const FENCE = /^([ \t]*)(?:(`{3,})([^`]*)|(~{3,})(.*))$/;
const MARKER = /\[작업 ([^\s/\\\]]+) \/ 스텝 (\d+)\]/g;

export const validTask = task => typeof task === "string" && /^[^\s/\\\]]+$/.test(task) && task !== "." && task !== "..";

export const specPath = (root, task) => path.join(root, "projects", task, "SPEC.md");

export const baseDir = (root, task) => task === "harness" ? path.resolve(root) : path.join(root, "projects", task);

function opensBash(line) {
  const open = FENCE.exec(line ?? "");
  return Boolean(open) && (open[3] ?? open[5]).trim().split(/\s+/)[0] === "bash";
}

export function parseSpec(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n"), steps = [], errors = [], headings = [], notes = new Set();
  let step = null, fence = null, noting = false;
  lines.forEach((raw, index) => {
    const line = index ? raw : raw.replace(/^\uFEFF/, "");
    if (!fence && line.startsWith("## ")) noting = line.trimEnd() === "## 결정 기록";
    else if (noting) notes.add(index);
    if (fence) {
      const close = line.trim();
      if (close.length >= fence.mark.length && close === fence.mark[0].repeat(close.length)) {
        const command = fence.body.join("\n");
        if (fence.step && fence.lang === "bash" && command.trim()) fence.step.commands.push(command);
        fence = null;
      } else fence.body.push(line.startsWith(fence.indent) ? line.slice(fence.indent.length) : line);
      return;
    }
    const open = FENCE.exec(line);
    if (open) {
      fence = { indent: open[1], mark: open[2] ?? open[4], lang: (open[3] ?? open[5]).trim().split(/\s+/)[0], body: [], step };
      return;
    }
    if (/^###? /.test(line) || STEP_LIKE.test(line)) {
      step = null;
      if (noting && STEP_LIKE.test(line)) {
        errors.push(`${index + 1}행: 결정 기록 안에 스텝 제목`);
        return;
      }
      const found = STEP.exec(line);
      if (found) {
        step = { number: Number(found[2]), state: found[1], name: found[3], kind: found[4], files: [], commands: [], errors: [] };
        if (steps.some(other => other.number === step.number)) errors.push(`스텝 번호 중복: ${step.number}`);
        steps.push(step);
        headings.push(index);
      } else if (STEP_LIKE.test(line)) errors.push(`${index + 1}행: 스텝 제목 형식 오류`);
      return;
    }
    if (!step) return;
    const files = /^\s*- 수정 허용 파일:(.*)$/.exec(line);
    if (files) step.files.push(...Array.from(files[1].matchAll(/`([^`]+)`/g), found => found[1]));
    const done = /^\s*- 완료 체크:(.*)$/.exec(line);
    if (done) {
      const value = done[1].trim(), command = /^`([^`]+)`$/.exec(value);
      if (command) step.commands.push(command[1]);
      else if (value.includes("`")) step.errors.push(`${index + 1}행: 완료 체크에 백틱과 설명이 섞임`);
      else if (!value && !opensBash(lines.slice(index + 1).find(next => next.trim()))) step.errors.push(`${index + 1}행: 빈 완료 체크 뒤에 bash 펜스가 없음`);
    }
  });
  if (fence) errors.push("닫히지 않은 코드 펜스");
  return { steps, errors, headings, notes };
}

export function fingerprint(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const { headings, notes } = parseSpec(text);
  for (const index of headings) lines[index] = lines[index].replace(/\[[ x?-]\]/, "[ ]");
  return createHash("sha256").update(lines.filter((_, index) => !notes.has(index)).join("\n")).digest("hex");
}

export function readSpec(root, task) {
  if (!validTask(task)) return null;
  let text;
  try { text = fs.readFileSync(specPath(root, task), "utf8"); }
  catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  }
  return { ...parseSpec(text), hash: fingerprint(text) };
}

export function parseMarker(prompt) {
  if (typeof prompt !== "string") return null;
  const found = Array.from(prompt.matchAll(MARKER), match => ({ task: match[1], step: Number(match[2]) }));
  if (!found.length || found.some(other => other.task !== found[0].task || other.step !== found[0].step)) return null;
  return validTask(found[0].task) ? found[0] : null;
}

export function matchesAllowed(relative, patterns) {
  const fold = value => {
    const posix = path.posix.normalize(value.replaceAll("\\", "/"));
    return process.platform === "win32" ? posix.toLowerCase() : posix;
  };
  if (!relative || path.isAbsolute(relative)) return false;
  const target = fold(relative);
  if (target === ".." || target.startsWith("../")) return false;
  return patterns.some(pattern => {
    const allowed = fold(pattern);
    return target === allowed || path.posix.matchesGlob(target, allowed);
  });
}
