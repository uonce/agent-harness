import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url)), status = path.join(here, "../scripts/agent-status.mjs");
const suites = {
  base: dir => ["check-base.mjs", status, dir],
  collect: dir => ["check.mjs", "collect", dir],
  ui: dir => ["check.mjs", "ui", dir],
  render: dir => ["check-render.mjs", dir],
  "guard-A": dir => ["check-guard.mjs", dir, "A"],
  "guard-BC": dir => ["check-guard.mjs", dir, "BC"],
  "guard-D": dir => ["check-guard.mjs", dir, "D"],
  "guard-E": dir => ["check-guard.mjs", dir, "E"],
  "guard-G": dir => ["check-guard.mjs", dir, "G"],
  "commit-RSTU": dir => ["check-commit.mjs", dir, "RSTU"],
  "commit-VZ": dir => ["check-commit.mjs", dir, "VZ"],
  verify: dir => ["check-verify.mjs", dir],
  research: dir => ["check-research.mjs", dir],
  docs: () => ["check-docs.mjs"],
  "guard-F": dir => ["check-guard.mjs", dir, "F"],
  "review-A": dir => ["check-review.mjs", dir, "A"],
  "review-C": dir => ["check-review.mjs", dir, "C"],
  "review-M": dir => ["check-review.mjs", dir, "M"],
};
const groups = { commit: ["commit-RSTU", "commit-VZ"], guard: ["guard-A", "guard-BC", "guard-D", "guard-E", "guard-F", "guard-G"], review: ["review-A", "review-C", "review-M"] };
const slowest = ["commit-RSTU", "commit-VZ", "review-C", "review-A", "review-M", "guard-G", "research", "guard-BC", "verify"];
const names = process.argv.slice(2).length ? process.argv.slice(2).flatMap(name => groups[name] ?? name) : [...new Set([...slowest, ...Object.keys(suites)])];
const unknown = names.filter(name => !suites[name]);
if (unknown.length) { console.error(`알 수 없는 테스트: ${unknown.join(", ")} (가능: ${[...Object.keys(groups), ...Object.keys(suites)].join(", ")})`); process.exit(2); }
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "harness-"));
const run = name => new Promise(ok => {
  const [file, ...args] = suites[name](path.join(temp, name));
  const child = spawn("node", [path.join(here, file), ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", data => output += data);
  child.on("close", code => ok({ name, code, output }));
});
const results = [], queue = names.entries();
const limit = Math.max(2, Math.min(6, os.availableParallelism() - 2));
await Promise.all(Array.from({ length: limit }, async () => {
  for (const [index, name] of queue) results[index] = await run(name);
}));
for (const { name, code, output } of results) console.log(`== ${name} (exit ${code})\n${output.trim()}`);
const failed = results.filter(r => r.code !== 0).map(r => r.name);
if (!failed.length) {
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  catch { console.log(`임시 폴더를 지우지 못했다: ${temp}`); }
}
console.log(failed.length ? `FAILED ${failed.join(" ")} (${temp})` : "ALL_OK");
process.exit(failed.length ? 1 : 0);
