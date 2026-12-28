import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const now = Date.now();
const scripts = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scripts, "..");
const args = process.argv.slice(2);
const rebuilding = args[0] === "--rebuild";
const tool = (!rebuilding && args[0]) || "claude";
const runtime = args[1] ?? path.join(root, ".runtime");
const file = name => path.join(runtime, name);
const TOKEN_KEYS = ["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"];

function retry(action, attempts = 40) {
  for (let i = 1; ; i++) {
    try { return action(); }
    catch (error) {
      if (i >= attempts || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 + Math.random() * 20);
    }
  }
}

function attempt(action) {
  try { return action() ?? null; } catch { return null; }
}

function parseLines(text) {
  return text.split("\n").flatMap(line => {
    const value = attempt(() => JSON.parse(line));
    return value && typeof value === "object" ? [value] : [];
  });
}

function readLog() {
  return fs.existsSync(file("events.jsonl")) ? retry(() => fs.readFileSync(file("events.jsonl"))) : Buffer.alloc(0);
}

function readTranscript(target) {
  const result = { tokens: null, model: null, title: null, report: null, started: null };
  const text = attempt(() => fs.readFileSync(target, "utf8"));
  if (!text) return result;
  const usage = new Map();
  for (const row of parseLines(text)) {
    result.started ??= Date.parse(row.timestamp) || null;
    if (row.type === "ai-title") result.title = row.aiTitle ?? result.title;
    if (row.type !== "assistant" || !row.message) continue;
    const { id, model, usage: used, content } = row.message;
    if (model && model !== "<synthetic>") result.model = model;
    if (used) usage.set(id ?? row.uuid, used);
    for (const block of Array.isArray(content) ? content : []) {
      const report = block.type === "text" ? block.text : block.name === "SubagentHandback" ? block.input?.message : null;
      if (report) result.report = report;
    }
  }
  if (usage.size) {
    result.tokens = Object.fromEntries(TOKEN_KEYS.map(key =>
      [key, [...usage.values()].reduce((sum, used) => sum + (Number(used[key]) || 0), 0)]));
  }
  return result;
}

function agentModel(role) {
  if (tool !== "claude" || !/^[\w-]+$/.test(role)) return null;
  const text = attempt(() => fs.readFileSync(path.join(root, ".claude", "agents", `${role}.md`), "utf8"));
  const model = text?.match(/^---\r?\n([\s\S]*?)\r?\n---/)?.[1].match(/^model:\s*["']?([^"'\s#]+)/m)?.[1];
  return model && model !== "inherit" ? model : null;
}

function phaseOf(role) {
  const agents = attempt(() => JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8")).single_agents) ?? {};
  return Object.keys(agents).find(phase => agents[phase] === role) ?? "execute";
}

function describeCall(input, base) {
  const call = input.tool_input ?? {};
  const role = call.subagent_type || "general-purpose";
  return {
    ...base, id: input.tool_use_id ?? "", parent_id: base.session, phase: phaseOf(role), role, tool,
    model: call.model ?? agentModel(role), task: call.description ?? null, status: "requested",
    duration_ms: null, tokens: null, tool_use_id: input.tool_use_id ?? null, note: "",
  };
}

function describeLead(input, base, log) {
  const counted = base.event !== "SessionStart";
  const transcript = readTranscript(input.transcript_path);
  const started = log.find(e => e.session === base.session && e.event === "SessionStart")?.ts ?? transcript.started;
  return {
    ...base, id: base.session, parent_id: null, phase: "plan", role: "lead", tool,
    model: transcript.model ?? input.model ?? null, task: transcript.title,
    status: base.event === "SessionEnd" ? "done" : "running",
    duration_ms: counted && started ? base.ts - started : null,
    tokens: counted ? transcript.tokens : null,
    note: (counted && transcript.report) || "",
  };
}

function describeWorker(input, base, log) {
  const id = input.agent_id;
  const role = input.agent_type ?? "";
  const stopped = base.event === "SubagentStop";
  const target = input.agent_transcript_path
    ?? (input.transcript_path ?? "").replace(/\.jsonl$/, path.join(path.sep, "subagents", `agent-${id}.jsonl`));
  const meta = attempt(() => JSON.parse(fs.readFileSync(target.replace(/\.jsonl$/, ".meta.json"), "utf8"))) ?? {};
  const transcript = stopped ? readTranscript(target) : {};
  const mine = log.filter(e => e.id === id && e.session === base.session);
  const calls = log.filter(e => e.event === "PreToolUse" && e.session === base.session && e.role === role);
  const claimed = new Set(log.filter(e => e.event !== "PreToolUse" && e.id !== id).map(e => e.tool_use_id));
  const known = meta.toolUseId ?? mine.findLast(e => e.tool_use_id)?.tool_use_id;
  const call = calls.find(e => known ? e.tool_use_id === known : !claimed.has(e.tool_use_id));
  const note = stopped ? input.last_assistant_message || transcript.report || "" : "";
  const failed = /^[\s\-*`]*result[\s*`]*:[\s*`]*fail\b/im.test(note);
  return {
    ...base, id, parent_id: base.session, phase: phaseOf(role), role, tool,
    model: call?.model ?? agentModel(role) ?? transcript.model ?? null,
    task: call?.task ?? meta.description ?? null,
    status: !stopped ? "running" : failed ? "fail" : "done",
    duration_ms: stopped && mine.at(-1)?.event === "SubagentStart" ? base.ts - mine.at(-1).ts : null,
    tokens: transcript.tokens ?? null,
    tool_use_id: known ?? call?.tool_use_id ?? null,
    note,
  };
}

function describe(input, ts, log) {
  const base = { ts, event: input.hook_event_name ?? "", session: input.session_id ?? "" };
  if (base.event === "PreToolUse") return describeCall(input, base);
  return input.agent_id ? describeWorker(input, base, log) : describeLead(input, base, log);
}

function replace(name, content) {
  const temp = file(`${name}.${process.pid}.tmp`);
  try {
    fs.writeFileSync(temp, content);
    retry(() => fs.renameSync(temp, file(name)));
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function publish() {
  for (let written = -1; written !== retry(() => fs.statSync(file("events.jsonl")).size);) {
    const log = readLog();
    const events = parseLines(log.toString("utf8"));
    const counted = new Map(events.filter(e => e.id && e.tokens).map(e => [e.id, e.tokens]));
    const snapshots = new Map(events.filter(e => e.event === "LeadUsage").map(e => [e.session, e]));
    const visible = events.filter(e => e.role && e.event !== "PreToolUse"
      && (e.event !== "LeadUsage" || snapshots.get(e.session) === e)).slice(-500);
    const totals = Object.fromEntries(TOKEN_KEYS.map(key =>
      [key, [...counted.values()].reduce((sum, tokens) => sum + tokens[key], 0)]));
    const meta = { published: Date.now(), nodes: counted.size, totals: counted.size ? totals : null };
    replace("status-data.js", `window.AGENT_META = ${JSON.stringify(meta)};\nwindow.AGENT_EVENTS = [\n${
      visible.map(e => JSON.stringify(e)).join(",\n")}\n];\n`);
    written = log.length;
  }
  const template = path.join(scripts, "status.template.html");
  const page = file("status.html");
  if (rebuilding || !fs.existsSync(page) || fs.statSync(template).mtimeMs > fs.statSync(page).mtimeMs) {
    retry(() => fs.copyFileSync(template, page));
  }
}

function rebuild() {
  const config = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude");
  const transcripts = path.join(config, "projects", root.replace(/[^a-zA-Z0-9]/g, "-"));
  const transcriptOf = session => path.join(transcripts, `${session}.jsonl`);
  const backup = file(`events.${now}.bak.jsonl`);
  retry(() => fs.copyFileSync(file("events.jsonl"), backup));
  for (let source = null; source?.length !== fs.statSync(file("events.jsonl")).size;) {
    source = readLog();
    const log = [];
    for (const old of parseLines(source.toString("utf8"))) {
      if (old.event === "PreToolUse") { log.push(old); continue; }
      const worker = old.event.startsWith("Subagent");
      const next = describe({
        hook_event_name: old.event, session_id: old.session, transcript_path: transcriptOf(old.session),
        agent_id: worker ? old.id : undefined, agent_type: old.role ?? old.agent,
        last_assistant_message: "source" in old ? "" : old.note,
      }, old.ts, log);
      for (const key of Object.keys(next)) if (next[key] === null || next[key] === "") next[key] = old[key] ?? next[key];
      if (old.status) next.status = old.status;
      next.tool = old.tool ?? old.source ?? next.tool;
      log.push(next);
    }
    for (const session of new Set(log.map(e => e.session))) {
      if (log.some(e => e.session === session && ["SessionEnd", "LeadUsage"].includes(e.event))) continue;
      log.push(describe({ hook_event_name: "LeadUsage", session_id: session, transcript_path: transcriptOf(session) }, now, log));
    }
    if (source.length === fs.statSync(file("events.jsonl")).size) {
      replace("events.jsonl", log.map(e => JSON.stringify(e) + "\n").join(""));
      console.log(`rebuilt ${log.length} events, backup: ${backup}`);
      return;
    }
  }
}

try {
  if (rebuilding) {
    rebuild();
  } else {
    const input = JSON.parse(fs.readFileSync(0, "utf8"));
    const log = parseLines(readLog().toString("utf8"));
    const lines = [describe(input, now, log)];
    if (input.hook_event_name === "SubagentStop") {
      lines.push(describe({ ...input, hook_event_name: "LeadUsage", agent_id: undefined }, now, log));
    }
    fs.mkdirSync(runtime, { recursive: true });
    retry(() => fs.appendFileSync(file("events.jsonl"), lines.map(line => JSON.stringify(line) + "\n").join("")));
  }
  publish();
} catch (error) {
  console.error(`agent-status: ${error.message}`);
  process.exitCode = 1;
}
