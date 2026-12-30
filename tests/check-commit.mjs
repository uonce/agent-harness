import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [folder, only = "RSTUVZ"] = process.argv.slice(2), dir = path.resolve(folder);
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
const head = root => run(root, "git", "rev-parse", "-q", "--verify", "HEAD").out.trim();
const commit = (root, ...args) => run(root, "git", "commit", "-q", "-m", "c", ...args);
const install = root => run(root, "node", "scripts/commit-check.mjs", "install");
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
const settings = (root, command = "node test.mjs", extra = {}) =>
  write(root, "config.json", JSON.stringify({ commit_tests: command === null ? {} : { harness: command }, ...extra }));
function tower({ installed = true } = {}) {
  const root = path.join(dir, `t${++count}`);
  for (const file of ["scripts/commit-check.mjs", "scripts/review.mjs", "scripts/spec.mjs", ".githooks/pre-commit", ".githooks/pre-merge-commit", ".gitattributes"]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.copyFileSync(path.join(source, file), path.join(root, file));
  }
  write(root, ".gitignore", "projects/\nout/\n");
  write(root, "test.mjs", "import fs from \"node:fs\";\nprocess.exit(fs.readFileSync(\"a.txt\", \"utf8\").includes(\"bad\") ? 1 : 0);\n");
  write(root, "a.txt", "good\n");
  write(root, "b.txt", "good\n");
  settings(root);
  git(root, "init", "-q");
  git(root, "add", "-A");
  if (installed) {
    const result = install(root);
    assert.equal(result.code, 0, result.text);
  }
  return root;
}
const stage = (root, file, text) => { write(root, file, text); git(root, "add", file); };

check("R 테스트가 통과하면 커밋, 실패하면 차단", () => {
  const root = tower();
  passes(root);
  stage(root, "a.txt", "bad\n");
  blocks(root, /테스트가 실패했다 \(exit 1\)/);
  stage(root, "a.txt", "better\n");
  passes(root);
});
check("R 시간이 넘으면 차단", () => {
  const root = tower();
  settings(root, "node -e \"setTimeout(()=>{},60000)\"", { timeouts_sec: { execute: 2 } });
  git(root, "add", "config.json");
  const started = Date.now();
  blocks(root, /2초를 넘었다/);
  assert.ok(Date.now() - started < 30000, "테스트 프로세스가 끝나야 함");
});
check("S 테스트 명령이 없으면 차단", () => {
  const root = tower();
  settings(root, null);
  git(root, "add", "config.json");
  blocks(root, /'harness' 저장소의 테스트 명령이 없다.*commit_tests\.harness/);
  fs.rmSync(path.join(root, "config.json"));
  git(root, "add", "-A");
  blocks(root, /테스트 명령이 없다/);
});
check("T 올린 파일에 올리지 않은 수정이 있으면 차단", () => {
  const root = tower();
  passes(root);
  stage(root, "a.txt", "staged\n");
  write(root, "a.txt", "loose\n");
  blocks(root, /올리지 않은 수정.*a\.txt/);
  git(root, "add", "a.txt");
  write(root, "b.txt", "loose\n");
  passes(root);
  git(root, "rm", "-q", "--cached", "a.txt");
  blocks(root, /올리지 않은 수정.*a\.txt/);
  git(root, "add", "a.txt");
  stage(root, "new.txt", "one\n");
  fs.rmSync(path.join(root, "new.txt"));
  blocks(root, /올리지 않은 수정.*new\.txt/);
});
check("T commit -a와 경로 지정 커밋", () => {
  const root = tower();
  passes(root);
  write(root, "a.txt", "all\n");
  passes(root, "-a");
  write(root, "b.txt", "only\n");
  passes(root, "b.txt");
  write(root, "a.txt", "bad\n");
  blocks(root, /테스트가 실패했다/, "-a");
});
check("T 테스트 중에 파일이 바뀌면 차단", () => {
  for (const [body, staged] of [
    ["fs.appendFileSync(\"b.txt\", \"x\\n\")", false],
    ["fs.writeFileSync(\"new.txt\", \"x\\n\")", false],
    ["fs.appendFileSync(\"a.txt\", \"x\\n\"); execFileSync(\"git\", [\"add\", \"a.txt\"])", true],
    ["fs.appendFileSync(\"loose.txt\", \"x\\n\")", false],
  ]) {
    const root = tower();
    write(root, "loose.txt", "tracked\n");
    git(root, "add", "loose.txt");
    passes(root);
    write(root, "loose.txt", "before\n");
    write(root, "test.mjs", `import fs from "node:fs";\nimport { execFileSync } from "node:child_process";\n${body};\n`);
    git(root, "add", "test.mjs");
    blocks(root, staged ? /파일이 바뀌었다|올리지 않은/ : /테스트를 돌리는 동안 파일이 바뀌었다/);
  }
  const root = tower();
  write(root, "test.mjs", "import fs from \"node:fs\";\nfs.mkdirSync(\"out\", { recursive: true });\nfs.writeFileSync(\"out/log\", \"x\");\n");
  git(root, "add", "test.mjs");
  passes(root);
});
check("U git 환경 변수를 테스트에 넘기지 않음", () => {
  const root = tower(), record = path.join(dir, `env${count}.json`), inner = path.join(dir, `inner${count}`);
  write(root, "test.mjs", `import fs from "node:fs";
import { execFileSync } from "node:child_process";
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify(Object.keys(process.env).filter(key => /^GIT_/i.test(key))));
const inner = ${JSON.stringify(inner)};
fs.mkdirSync(inner, { recursive: true });
const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: inner });
git("init", "-q");
fs.writeFileSync(inner + "/inner.txt", "x");
git("add", "-A");
git("commit", "-q", "-m", "inner");
`);
  git(root, "add", "test.mjs");
  passes(root);
  assert.deepEqual(JSON.parse(fs.readFileSync(record, "utf8")), []);
  assert.equal(git(root, "log", "--format=%s"), "c");
  assert.ok(!git(root, "ls-files").includes("inner.txt"));
  assert.equal(git(inner, "log", "--format=%s"), "inner");
});
check("V 설치", () => {
  const root = tower({ installed: false }), demo = path.join(root, "projects/demo"), other = path.join(root, "projects/other"), own = path.join(root, "projects/own");
  for (const folder of [demo, other, own, path.join(root, "projects/plain")]) fs.mkdirSync(folder, { recursive: true });
  for (const folder of [demo, other, own]) git(folder, "init", "-q");
  git(other, "config", "core.hooksPath", "mine");
  write(own, ".githooks/pre-commit", "#!/bin/sh\nexit 0\n");
  const first = install(root);
  assert.equal(first.code, 1, first.text);
  assert.match(first.text, /'other'.*'mine'.*바꾸지 않았다/);
  assert.match(first.text, /'own'.*바꾸지 않았다/);
  assert.equal(git(root, "config", "core.hooksPath"), ".githooks");
  assert.equal(git(demo, "config", "core.hooksPath"), ".githooks");
  assert.equal(git(other, "config", "core.hooksPath"), "mine");
  assert.equal(run(own, "git", "config", "core.hooksPath").code, 1);
  assert.equal(fs.readFileSync(path.join(own, ".githooks/pre-commit"), "utf8"), "#!/bin/sh\nexit 0\n");
  assert.equal(git(demo, "status", "--porcelain", "-uall"), "");
  install(root);
  assert.equal(fs.readFileSync(path.join(demo, ".git/info/exclude"), "utf8").split("\n").filter(line => line === "/.githooks/pre-commit").length, 1);
});
check("S,V 작업 저장소도 자기 테스트 명령으로 검사", () => {
  const root = tower({ installed: false }), demo = path.join(root, "projects/demo");
  fs.mkdirSync(demo, { recursive: true });
  git(demo, "init", "-q");
  assert.equal(install(root).code, 0);
  stage(demo, "x.txt", "x\n");
  blocks(demo, /'demo' 저장소의 테스트 명령이 없다/);
  write(root, "config.json", JSON.stringify({ commit_tests: { demo: "node -e \"process.exit(require('fs').existsSync('x.txt')?0:1)\"" } }));
  passes(demo);
});
check("V 설치 전에는 검사하지 않고 알 수 없는 인자는 거절", () => {
  const root = tower({ installed: false });
  stage(root, "a.txt", "bad\n");
  passes(root);
  assert.equal(run(root, "node", "scripts/commit-check.mjs", "instal").code, 1);
});
check("R 줄바꿈: autocrlf가 켜져 있어도 LF로 꺼내고 바이너리는 그대로", () => {
  const root = path.join(dir, `eol${++count}`), binary = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 10, 13, 10]);
  fs.mkdirSync(root, { recursive: true });
  git(root, "init", "-q");
  git(root, "config", "core.autocrlf", "true");
  fs.copyFileSync(path.join(source, ".gitattributes"), path.join(root, ".gitattributes"));
  const texts = ["a.mjs", "b.md", "c.json", "d.ps1", ".githooks/pre-commit", ".githooks/pre-merge-commit"], binaries = ["i.png", "blob.dat"];
  for (const file of texts) write(root, file, "one\r\ntwo\r\n");
  for (const file of binaries) write(root, file, binary);
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "c");
  for (const file of [...texts, ...binaries]) fs.rmSync(path.join(root, file));
  git(root, "checkout", "--", ".");
  for (const file of texts) assert.equal(fs.readFileSync(path.join(root, file), "utf8"), "one\ntwo\n", file);
  for (const file of binaries) assert.deepEqual(fs.readFileSync(path.join(root, file)), binary, file);
});
check("Z2 올리지 않은 새 파일이 있으면 차단", () => {
  const root = tower();
  passes(root);
  stage(root, "a.txt", "better\n");
  write(root, "src/새 파일.txt", "x\n");
  blocks(root, /새 파일이 있다: src\/새 파일\.txt\./);
  write(root, "out/log", "ignored\n");
  git(root, "add", "src");
  passes(root);
  write(root, "b.txt", "only\n");
  write(root, "new.txt", "x\n");
  blocks(root, /새 파일이 있다: new\.txt\./, "b.txt");
  blocks(root, /새 파일이 있다: new\.txt\./, "-a");
  git(root, "add", "new.txt");
  blocks(root, /새 파일이 있다: new\.txt\./, "b.txt");
  passes(root, "b.txt", "new.txt");
  assert.equal(git(root, "status", "--porcelain", "-uall"), "");
});
check("Z3 병합 커밋도 테스트를 통과해야 만들어진다", () => {
  const root = tower(), runs = path.join(dir, `runs${count}`);
  write(root, "test.mjs", `import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(runs)}, "x");
process.exit(fs.existsSync("x.txt") && fs.existsSync("y.txt") || fs.readFileSync("a.txt", "utf8").includes("bad") ? 1 : 0);
`);
  git(root, "add", "test.mjs");
  passes(root);
  const main = git(root, "branch", "--show-current"), count_ = () => fs.readFileSync(runs, "utf8").length;
  const branch = (name, file, text) => {
    git(root, "checkout", "-q", "-b", name, main);
    stage(root, file, text);
    passes(root);
    git(root, "checkout", "-q", main);
  };
  const merge = name => run(root, "git", "merge", "--no-ff", "--no-edit", name);
  branch("clean", "c.txt", "c\n");
  branch("side", "x.txt", "x\n");
  branch("conflict", "a.txt", "theirs\n");
  stage(root, "y.txt", "y\n");
  passes(root);
  let before = head(root), ran = count_(), result = merge("clean");
  assert.equal(result.code, 0, result.text);
  assert.notEqual(head(root), before);
  assert.equal(count_(), ran + 1);
  before = head(root), ran = count_(), result = merge("side");
  assert.notEqual(result.code, 0, "병합이 막혀야 함");
  assert.match(result.text, /테스트가 실패했다/);
  assert.equal(head(root), before);
  assert.equal(count_(), ran + 1);
  blocks(root, /테스트가 실패했다/);
  git(root, "merge", "--abort");
  stage(root, "a.txt", "ours\n");
  passes(root);
  before = head(root), ran = count_();
  assert.notEqual(merge("conflict").code, 0);
  assert.equal(count_(), ran);
  stage(root, "a.txt", "resolved\n");
  passes(root);
  assert.equal(count_(), ran + 1);
  assert.equal(git(root, "log", "-1", "--format=%p").split(" ").length, 2);
});
check("Z3 설치는 두 훅을 넣고 빠진 것만 채운다", () => {
  const root = tower({ installed: false }), demo = path.join(root, "projects/demo");
  fs.mkdirSync(demo, { recursive: true });
  git(demo, "init", "-q");
  assert.equal(install(root).code, 0);
  const hooks = [".githooks/pre-commit", ".githooks/pre-merge-commit"];
  const listed = () => fs.readFileSync(path.join(demo, ".git/info/exclude"), "utf8").split("\n");
  for (const hook of hooks) assert.match(fs.readFileSync(path.join(demo, hook), "utf8"), /commit-check\.mjs/);
  fs.rmSync(path.join(demo, hooks[1]));
  fs.writeFileSync(path.join(demo, ".git/info/exclude"), `/${hooks[0]}\n`);
  const result = install(root);
  assert.equal(result.code, 0, result.text);
  assert.ok(fs.existsSync(path.join(demo, hooks[1])));
  for (const hook of hooks) assert.equal(listed().filter(line => line === `/${hook}`).length, 1, hook);
  assert.equal(git(demo, "status", "--porcelain", "-uall"), "");
  write(demo, hooks[1], "#!/bin/sh\nexit 0\n");
  assert.match(install(root).text, /'demo': \.githooks\/pre-merge-commit이 이미 있다/);
  assert.equal(fs.readFileSync(path.join(demo, hooks[1]), "utf8"), "#!/bin/sh\nexit 0\n");
});
check("Z4 .git/hooks에 쓰는 훅이 있으면 설치하지 않고 알린다", () => {
  const root = tower({ installed: false }), demo = path.join(root, "projects/demo");
  fs.mkdirSync(demo, { recursive: true });
  git(demo, "init", "-q");
  for (const folder of [root, demo]) write(folder, ".git/hooks/pre-push", "#!/bin/sh\nexit 0\n");
  const first = install(root);
  assert.equal(first.code, 1, first.text);
  for (const name of ["harness", "demo"]) assert.match(first.text, new RegExp(`'${name}': .*pre-push.*바꾸지 않았다`));
  for (const folder of [root, demo]) assert.equal(run(folder, "git", "config", "core.hooksPath").code, 1);
  assert.ok(!fs.existsSync(path.join(demo, ".githooks")));
  for (const folder of [root, demo]) git(folder, "config", "core.hooksPath", ".githooks");
  const again = install(root);
  assert.equal(again.code, 0, again.text);
  assert.ok(fs.existsSync(path.join(demo, ".githooks/pre-merge-commit")));
});
check("Z4 git이 부르지 않는 파일은 훅으로 세지 않는다", () => {
  const root = tower({ installed: false }), demo = path.join(root, "projects/demo");
  fs.mkdirSync(demo, { recursive: true });
  git(demo, "init", "-q");
  write(root, ".git/hooks/pre-commit.bak", "#!/bin/sh\nexit 0\n");
  write(demo, ".git/hooks/README", "설명\n");
  const result = install(root);
  assert.equal(result.code, 0, result.text);
  for (const folder of [root, demo]) assert.equal(git(folder, "config", "core.hooksPath"), ".githooks");
});
console.log(failed ? `COMMIT_FAILED ${failed}` : "COMMIT_OK");
process.exitCode = failed ? 1 : 0;
