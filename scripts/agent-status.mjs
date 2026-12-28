import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseMarker } from "./spec.mjs";

const now = Date.now();
const scripts = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scripts, "..");
const args = process.argv.slice(2);
const rebuilding = args[0] === "--rebuild";
const publishing = args[0] === "--publish";
const tool = (!rebuilding && !publishing && args[0]) || "claude";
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

function ifPresent(action, fallback) {
  try { return retry(action); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    return fallback;
  }
}

function readLog() {
  return ifPresent(() => fs.readFileSync(file("events.jsonl")), Buffer.alloc(0));
}

function logSize() {
  return ifPresent(() => fs.statSync(file("events.jsonl")).size, 0);
}

function loadLog(buffer) {
  return parseLines(buffer.toString("utf8")).sort((a, b) => (a.ts || 0) - (b.ts || 0));
}

function totalOf(tokens) {
  return tokens ? TOKEN_KEYS.reduce((sum, key) => sum + tokens[key], 0) : -1;
}

function largestBy(events, keyOf) {
  return events.reduce((found, e) =>
    totalOf(found.get(keyOf(e))?.tokens) > totalOf(e.tokens) ? found : found.set(keyOf(e), e), new Map());
}

function readTranscript(target) {
  const result = { tokens: null, model: null, title: null, report: null, handback: null, started: null };
  const text = attempt(() => fs.readFileSync(target, "utf8"));
  if (!text) return result;
  const usage = new Map();
  for (const row of parseLines(text)) {
    result.started ??= Date.parse(row.timestamp) || null;
    if (row.type === "ai-title") result.title = row.aiTitle ?? result.title;
    if (row.type === "user" && !row.isMeta) {
      const sent = row.message?.content;
      if (!(Array.isArray(sent) && sent.some(block => block.type === "tool_result"))) result.handback = null;
    }
    if (row.type !== "assistant" || !row.message) continue;
    const { id, model, usage: used, content } = row.message;
    if (model && model !== "<synthetic>") result.model = model;
    if (used) usage.set(id ?? row.uuid, used);
    for (const block of Array.isArray(content) ? content : []) {
      const report = block.type === "text" ? block.text : block.name === "SubagentHandback" ? block.input?.message : null;
      if (report) result.report = report;
      if (report && block.name === "SubagentHandback") result.handback = report;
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
  const marker = parseMarker(call.prompt);
  return {
    ...base, id: input.tool_use_id ?? "", parent_id: base.session, phase: phaseOf(role), role, tool,
    model: call.model ?? agentModel(role), task: call.description ?? null, status: "requested",
    duration_ms: null, tokens: null, tool_use_id: input.tool_use_id ?? null, note: "",
    work: marker?.task ?? null, step: marker?.step ?? null,
  };
}

function describeLead(input, base, log) {
  const counted = base.event !== "SessionStart";
  const transcript = readTranscript(input.transcript_path);
  const marks = log.filter(e => e.session === base.session && ["SessionStart", "SessionEnd"].includes(e.event));
  const ended = marks.findLastIndex(e => e.event === "SessionEnd");
  const started = marks.length ? marks[ended + 1]?.ts : transcript.started;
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
  const unclaimed = calls.filter(e => !claimed.has(e.tool_use_id));
  const call = known ? calls.find(e => e.tool_use_id === known) : unclaimed.length === 1 ? unclaimed[0] : undefined;
  const note = stopped ? transcript.handback || input.last_assistant_message || transcript.report || "" : "";
  const failed = /^[\s\-*`]*result[\s*`]*:[\s*`]*fail\b/im.test(note);
  return {
    ...base, id, parent_id: base.session, phase: phaseOf(role), role, tool,
    model: call?.model ?? agentModel(role) ?? transcript.model ?? null,
    task: call?.task ?? meta.description ?? null,
    status: !stopped ? "running" : failed ? "fail" : "done",
    duration_ms: stopped && mine.at(-1)?.event === "SubagentStart" ? base.ts - mine.at(-1).ts : null,
    tokens: transcript.tokens ?? null,
    tool_use_id: known ?? call?.tool_use_id ?? null,
    work: call?.work ?? mine.findLast(e => e.work)?.work ?? null,
    step: call?.step ?? mine.findLast(e => e.step != null)?.step ?? null,
    note,
  };
}

function describeAbandoned(input, base, log) {
  const latest = new Map(log.filter(e => e.session === base.session && e.event?.startsWith("Subagent")).map(e => [e.id, e]));
  const stops = [];
  for (const start of [...latest.values()].filter(e => e.event === "SubagentStart")) {
    const stop = describeWorker(
      { transcript_path: input.transcript_path, agent_id: start.id, agent_type: start.role ?? start.agent },
      { ...base, event: "SubagentStop" }, [...log, ...stops]);
    stops.push({
      ...stop, model: stop.model ?? start.model ?? null, task: stop.task ?? start.task ?? null,
      tool: start.tool ?? start.source ?? stop.tool, status: "stopped", note: stop.note || "세션이 먼저 종료됨",
    });
  }
  return stops;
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
  for (let written = -1; written !== logSize();) {
    const log = readLog();
    const events = loadLog(log);
    const counted = largestBy(events.filter(e => e.id && e.tokens), e => e.id);
    const snapshots = largestBy(events.filter(e => e.event === "LeadUsage"), e => e.session);
    const visible = events.filter(e => e.event === "Verify" || (e.role && e.event !== "PreToolUse"
      && (e.event !== "LeadUsage" || snapshots.get(e.session) === e))).slice(-500);
    const totals = Object.fromEntries(TOKEN_KEYS.map(key =>
      [key, [...counted.values()].reduce((sum, e) => sum + e.tokens[key], 0)]));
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

function convert(events) {
  const config = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude");
  const transcripts = path.join(config, "projects", root.replace(/[^a-zA-Z0-9]/g, "-"));
  const transcriptOf = session => path.join(transcripts, `${session}.jsonl`);
  const log = [];
  for (const old of events) {
    if (old.event === "PreToolUse" || old.event === "Verify") { log.push(old); continue; }
    const worker = old.event.startsWith("Subagent");
    const input = {
      hook_event_name: old.event, session_id: old.session, transcript_path: transcriptOf(old.session),
      agent_id: worker ? old.id : undefined, agent_type: old.role ?? old.agent,
      last_assistant_message: "source" in old ? "" : old.note,
    };
    if (old.event === "SessionEnd") log.push(...describeAbandoned(input, { ts: old.ts, session: old.session }, log));
    const next = describe(input, old.ts, log);
    for (const key of Object.keys(next)) if (next[key] === null || next[key] === "") next[key] = old[key] ?? next[key];
    if (old.status && !(old.status === "done" && next.status === "fail")) next.status = old.status;
    next.tool = old.tool ?? old.source ?? next.tool;
    log.push(next);
  }
  for (const session of new Set(log.filter(e => e.event !== "Verify").map(e => e.session))) {
    if (log.some(e => e.session === session && ["SessionEnd", "LeadUsage"].includes(e.event))) continue;
    log.push(describe({ hook_event_name: "LeadUsage", session_id: session, transcript_path: transcriptOf(session) }, now, log));
  }
  return log;
}

function rebuild() {
  const events = file("events.jsonl");
  const backup = file(`events.${now}.bak.jsonl`);
  const append = data => retry(() => fs.appendFileSync(events, data));
  retry(() => fs.renameSync(events, backup));
  let moved = 0;
  try {
    const source = retry(() => fs.readFileSync(backup));
    const log = convert(loadLog(source));
    append(log.map(e => JSON.stringify(e) + "\n").join(""));
    moved = source.length;
    console.log(`rebuilt ${log.length} events, backup: ${backup}`);
  } finally {
    for (let rest; (rest = retry(() => fs.readFileSync(backup)).subarray(moved)).length; moved += rest.length) {
      append(rest.at(-1) === 10 ? rest : Buffer.concat([rest, Buffer.from("\n")]));
    }
  }
}

try {
  if (rebuilding) {
    rebuild();
  } else if (publishing) {
    fs.mkdirSync(runtime, { recursive: true });
  } else {
    const input = JSON.parse(fs.readFileSync(0, "utf8"));
    if (typeof input?.hook_event_name !== "string") throw new Error("invalid hook input");
    const log = loadLog(readLog());
    const lines = [describe(input, now, log)];
    if (input.hook_event_name === "SessionEnd" && !input.agent_id) {
      lines.unshift(...describeAbandoned(input, { ts: now, session: input.session_id ?? "" }, log));
    }
    if (input.hook_event_name === "SubagentStop") {
      lines.push(describe({ ...input, hook_event_name: "LeadUsage", agent_id: undefined }, now, log));
    }
    fs.mkdirSync(runtime, { recursive: true });
    retry(() => fs.appendFileSync(file("events.jsonl"), lines.map(line => JSON.stringify(line) + "\n").join("")));
  }
  publish();
} catch (error) {
  console.error(`agent-status: ${String(error?.message).replace(/\s+/g, " ")}`);
  process.exitCode = rebuilding || publishing ? 1 : 0;
}
