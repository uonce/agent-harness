import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [folder, only = "ACM"] = process.argv.slice(2), dir = path.resolve(folder);
fs.mkdirSync(dir, { recursive: true });
const globalConfig = path.join(dir, "gitconfig");
fs.writeFileSync(globalConfig, "[user]\n\tname = t\n\temail = t@example.com\n");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GIT_|GITHEAD_)/i.test(key)));
Object.assign(env, { GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1" });

let failed = 0, count = 0;
const check = (name, body) => {
  if (!only.includes(name[0])) return;
  try { body(); console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}: ${e.message.split("\n").slice(0, 8).join(" ")}`); }
};
const run = (cwd, command, ...args) => {
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 120000 });
  return { code: result.status, out: result.stdout, text: `${result.stdout}${result.stderr}` };
};
const git = (cwd, ...args) => {
  const result = run(cwd, "git", ...args);
  assert.equal(result.code, 0, `git ${args.join(" ")}: ${result.text}`);
  return result.out.trim();
};
const write = (root, file, text) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
};
const read = (root, file) => fs.readFileSync(path.join(root, file), "utf8");
const head = root => run(root, "git", "rev-parse", "-q", "--verify", "HEAD").out.trim();
const commit = (root, ...args) => run(root, "git", "commit", "-q", "-m", "c", ...args);
const passes = (root, ...args) => {
  const before = head(root), result = commit(root, ...args);
  assert.equal(result.code, 0, result.text);
  assert.notEqual(head(root), before);
};
const blocks = (root, pattern, ...args) => {
  const before = head(root), result = commit(root, ...args);
  assert.notEqual(result.code, 0, "커밋이 막혀야 함");
  assert.match(result.text, pattern);
  assert.equal(head(root), before);
};
const unreviewed = (...files) => new RegExp(`평가를 받지 않았거나 평가 뒤에 바뀐 파일이 있다: ${files.join(", ").replaceAll(".", "\\.")}\\. reviewer`);
const settings = (root, extra = { commit_review: ["harness"] }) => write(root, "config.json", JSON.stringify({ commit_tests: { harness: "node test.mjs" }, ...extra }));
const stage = (root, file, text) => { write(root, file, text); git(root, "add", file); };
const review = (root, ...args) => run(root, "node", "scripts/review.mjs", ...args);
const start = root => {
  const result = review(root, "start", "harness");
  assert.equal(result.code, 0, result.text);
  return { value: /평가 값: ([0-9a-f]{64})/.exec(result.out)?.[1], out: result.out };
};
const pass = root => {
  const result = review(root, "pass", "harness", start(root).value);
  assert.equal(result.code, 0, result.text);
};
const rows = root => fs.existsSync(path.join(root, ".runtime/reviews.jsonl")) ? read(root, ".runtime/reviews.jsonl").trim().split("\n").map(line => JSON.parse(line)) : [];

const templates = new Map();
function tower({ first = true } = {}) {
  if (!templates.has(first)) templates.set(first, build(path.join(dir, `template-${first}`), first));
  const root = path.join(dir, `t${++count}`);
  fs.cpSync(templates.get(first), root, { recursive: true });
  return root;
}
function build(root, first) {
  for (const file of ["scripts/commit-check.mjs", "scripts/review.mjs", "scripts/spec.mjs", ".githooks/pre-commit", ".githooks/pre-merge-commit", ".gitattributes"]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.copyFileSync(path.join(source, file), path.join(root, file));
  }
  write(root, ".gitignore", "projects/\n.runtime/\n");
  write(root, "test.mjs", "import fs from \"node:fs\";\nprocess.exit(fs.readFileSync(\"a.txt\", \"utf8\").includes(\"bad\") ? 1 : 0);\n");
  write(root, "a.txt", "good\n");
  write(root, "b.txt", "good\n");
  settings(root, { commit_review: [] });
  git(root, "init", "-q");
  git(root, "add", "-A");
  const installed = run(root, "node", "scripts/commit-check.mjs", "install");
  assert.equal(installed.code, 0, installed.text);
  if (first) {
    passes(root);
    settings(root);
    git(root, "add", "config.json");
    pass(root);
    passes(root);
  }
  return root;
}

check("A 평가 없이는 막고, 통과하면 커밋", () => {
  const root = tower();
  stage(root, "a.txt", "two\n");
  blocks(root, unreviewed("a.txt"));
  pass(root);
  passes(root);
  const row = rows(root).at(-1);
  assert.deepEqual([row.kind, row.task, row.repo, Object.keys(row.files), typeof row.ts], ["review", "harness", "harness", ["a.txt"], "number"]);
});
check("A 평가를 테스트보다 먼저 확인", () => {
  const root = tower();
  stage(root, "a.txt", "bad\n");
  blocks(root, unreviewed("a.txt"));
  pass(root);
  blocks(root, /테스트가 실패했다/);
});
check("A 평가 중에 고치면 통과할 수 없고, 평가 뒤에 고치면 막는다", () => {
  const root = tower();
  stage(root, "a.txt", "two\n");
  const { value } = start(root);
  write(root, "a.txt", "three\n");
  const before = rows(root).length, stale = review(root, "pass", "harness", value);
  assert.equal(stale.code, 1, stale.text);
  assert.match(stale.text, /start부터 다시/);
  assert.equal(rows(root).length, before);
  git(root, "add", "a.txt");
  pass(root);
  stage(root, "a.txt", "four\n");
  blocks(root, unreviewed("a.txt"));
});
check("A 지문은 스테이지와 무관하고 새 파일, 삭제, 이름 변경을 모두 담는다", () => {
  const root = tower();
  write(root, "a.txt", "two\n");
  write(root, "src/새 파일.txt", "x\n");
  fs.renameSync(path.join(root, "b.txt"), path.join(root, "c.txt"));
  const loose = start(root);
  for (const name of ["a.txt", "b.txt (삭제)", "c.txt", "src/새 파일.txt"]) assert.ok(loose.out.includes(`  ${name}\n`), name);
  assert.equal(git(root, "diff", "--cached", "--name-only"), "");
  git(root, "add", "-A");
  assert.equal(start(root).value, loose.value);
  git(root, "update-index", "--chmod=+x", "a.txt");
  assert.notEqual(start(root).value, loose.value);
});
check("A 바뀐 파일이 없거나 git 저장소가 아니면 기록하지 않는다", () => {
  const root = tower(), before = rows(root).length;
  assert.match(review(root, "start", "harness").text, /바뀐 파일이 없어/);
  const empty = review(root, "pass", "harness", "a".repeat(64));
  assert.equal(empty.code, 1);
  assert.match(empty.text, /바뀐 파일이 없어/);
  fs.mkdirSync(path.join(root, "projects/plain"), { recursive: true });
  for (const [task, pattern] of [["plain", /git 저장소가 아니/], ["..", /작업명이 올바르지 않다/]]) {
    const result = review(root, "start", task);
    assert.equal(result.code, 1);
    assert.match(result.text, pattern);
  }
  assert.match(review(root, "drop", "harness").text, /사용법/);
  fs.writeFileSync(path.join(root, ".git/index"), "broken");
  const broken = review(root, "start", "harness");
  assert.equal(broken.code, 1, broken.text);
  assert.equal(rows(root).length, before);
});
check("A autocrlf에서도 평가한 값과 커밋 값이 같다", () => {
  const root = tower();
  git(root, "config", "core.autocrlf", "true");
  fs.rmSync(path.join(root, ".gitattributes"));
  git(root, "add", "-A");
  pass(root);
  passes(root);
  write(root, "a.txt", "two\r\nlines\r\n");
  write(root, "n.txt", "new\r\n");
  pass(root);
  git(root, "add", "-A");
  passes(root);
});
check("A 처음 커밋도 평가를 확인", () => {
  const root = tower({ first: false });
  settings(root);
  git(root, "add", "config.json");
  blocks(root, /평가를 받지 않았거나.*a\.txt/);
  pass(root);
  passes(root);
});
check("C 일부만 평가되면 막고, 평가받은 것은 나눠서 커밋", () => {
  const root = tower();
  stage(root, "a.txt", "two\n");
  pass(root);
  stage(root, "b.txt", "two\n");
  blocks(root, unreviewed("b.txt"));
  pass(root);
  git(root, "reset", "-q", "b.txt");
  passes(root);
  passes(root, "b.txt");
});
check("C commit -a와 경로 지정 커밋은 커밋될 내용만 본다", () => {
  const root = tower();
  write(root, "a.txt", "two\n");
  blocks(root, unreviewed("a.txt"), "-a");
  pass(root);
  write(root, "b.txt", "unreviewed\n");
  blocks(root, unreviewed("b.txt"), "-a");
  blocks(root, unreviewed("b.txt"), "b.txt");
  passes(root, "a.txt");
  pass(root);
  passes(root, "-a");
});
check("C 삭제와 이름 변경", () => {
  const root = tower();
  git(root, "rm", "-q", "b.txt");
  blocks(root, unreviewed("b.txt"));
  pass(root);
  passes(root);
  git(root, "mv", "a.txt", "moved.txt");
  write(root, "test.mjs", "process.exit(0);\n");
  git(root, "add", "test.mjs");
  blocks(root, unreviewed("a.txt", "moved.txt", "test.mjs"));
  pass(root);
  passes(root);
});
check("C 예전 내용으로 되돌리면 다시 평가", () => {
  const root = tower();
  stage(root, "a.txt", "two\n");
  pass(root);
  passes(root);
  stage(root, "a.txt", "good\n");
  blocks(root, unreviewed("a.txt"));
});
check("M amend는 새로 바뀐 것만 본다", () => {
  const root = tower();
  stage(root, "a.txt", "two\n");
  pass(root);
  passes(root);
  passes(root, "--amend");
  stage(root, "b.txt", "two\n");
  blocks(root, unreviewed("b.txt"), "--amend");
  pass(root);
  passes(root, "--amend");
});
check("M 사용자의 평가 생략은 그 순간의 내용만 커밋", () => {
  const root = tower(), before = rows(root).length;
  const say = prompt => {
    const result = spawnSync("node", [path.join(source, "scripts/guard.mjs"), root], { input: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "S", cwd: root, prompt }), env: { ...env, AGENTS_GUARD: "" }, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  stage(root, "a.txt", "two\n");
  blocks(root, unreviewed("a.txt"));
  assert.match(say("평가 생략 harness"), /a\.txt/);
  assert.deepEqual(rows(root).slice(before).map(row => [row.kind, row.repo]), [["skip", "harness"]]);
  stage(root, "a.txt", "three\n");
  blocks(root, unreviewed("a.txt"));
  stage(root, "a.txt", "two\n");
  passes(root);
  stage(root, "a.txt", "three\n");
  blocks(root, unreviewed("a.txt"));
});
check("M 다른 저장소의 기록은 통하지 않고, 켜지 않은 저장소는 확인하지 않는다", () => {
  const root = tower();
  stage(root, "a.txt", "two\n");
  pass(root);
  write(root, ".runtime/reviews.jsonl", read(root, ".runtime/reviews.jsonl").replaceAll("\"repo\":\"harness\"", "\"repo\":\"demo\""));
  blocks(root, unreviewed("a.txt"));
  for (const extra of [{ commit_review: [] }, { commit_review: ["demo"] }, {}]) {
    settings(root, extra);
    git(root, "add", "-A");
    passes(root);
    stage(root, "a.txt", `${JSON.stringify(extra)}\n`);
  }
  for (const value of ["harness", null]) {
    settings(root, { commit_review: value });
    git(root, "add", "-A");
    blocks(root, /commit_review는 저장소 이름을 담은 배열/);
  }
});
check("C 병합: 충돌이 없으면 테스트만, 풀었으면 양쪽과 다른 파일만", () => {
  const root = tower(), main = git(root, "branch", "--show-current");
  const branch = (name, files) => {
    git(root, "checkout", "-q", "-b", name, main);
    for (const [file, text] of files) stage(root, file, text);
    pass(root);
    passes(root);
    git(root, "checkout", "-q", main);
    fs.rmSync(path.join(root, ".runtime"), { recursive: true });
  };
  const merge = (...args) => run(root, "git", "merge", "--no-ff", "--no-edit", ...args);
  branch("clean", [["c.txt", "c\n"]]);
  branch("conflict", [["a.txt", "theirs\n"], ["d.txt", "d\n"]]);
  branch("held", [["e.txt", "e\n"]]);
  stage(root, "a.txt", "ours\n");
  pass(root);
  passes(root);
  fs.rmSync(path.join(root, ".runtime"), { recursive: true });
  let before = head(root), result = merge("clean");
  assert.equal(result.code, 0, result.text);
  assert.notEqual(head(root), before);
  assert.notEqual(merge("conflict").code, 0);
  stage(root, "a.txt", "resolved\n");
  blocks(root, unreviewed("a.txt"));
  pass(root);
  passes(root);
  fs.rmSync(path.join(root, ".runtime"), { recursive: true });
  result = merge("--no-commit", "held");
  assert.equal(result.code, 0, result.text);
  passes(root);
  assert.equal(git(root, "log", "-1", "--format=%p").split(" ").length, 2);
});
console.log(failed ? `REVIEW_FAILED ${failed}` : "REVIEW_OK");
process.exitCode = failed ? 1 : 0;
