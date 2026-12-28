import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ts = Date.now();
const scripts = path.dirname(fileURLToPath(import.meta.url));
const [source = "claude", runtime = path.join(scripts, "..", ".runtime")] = process.argv.slice(2);
const file = name => path.join(runtime, name);

function retry(action, attempts = 40) {
  for (let i = 1; ; i++) {
    try { return action(); }
    catch (error) {
      if (i >= attempts || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 + Math.random() * 20);
    }
  }
}

function publish() {
  const temp = file(`status-data.js.${process.pid}.tmp`);
  try {
    for (let written = -1; written !== retry(() => fs.statSync(file("events.jsonl")).size);) {
      const log = retry(() => fs.readFileSync(file("events.jsonl")));
      const events = log.toString("utf8").split("\n").filter(line => /^\{.*\}$/.test(line)).slice(-500);
      fs.writeFileSync(temp, `window.AGENT_EVENTS = [\n${events.join(",\n")}\n];\n`);
      retry(() => fs.renameSync(temp, file("status-data.js")));
      written = log.length;
    }
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

try {
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  const event = input.hook_event_name ?? "";
  const message = input.last_assistant_message ?? "";
  const failed = /^[\s\-*`]*result[\s*`]*:[\s*`]*fail\b/im.test(message);
  const note = [...message.replace(/\s+/g, " ").trim()];
  const line = JSON.stringify({
    ts, event, source,
    session: input.session_id ?? "",
    id: input.agent_id ?? "",
    agent: input.agent_type ?? "",
    status: event === "SubagentStop" ? (failed ? "fail" : "done") : "",
    note: note.length > 200 ? note.slice(0, 200).join("") + "…" : note.join(""),
  });

  fs.mkdirSync(runtime, { recursive: true });
  retry(() => fs.appendFileSync(file("events.jsonl"), line + "\n"));
  publish();

  const template = path.join(scripts, "status.template.html");
  const page = file("status.html");
  if (!fs.existsSync(page) || fs.statSync(template).mtimeMs > fs.statSync(page).mtimeMs) {
    retry(() => fs.copyFileSync(template, page));
  }
} catch (error) {
  console.error(`agent-status: ${error.message}`);
  process.exitCode = 1;
}
