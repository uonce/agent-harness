import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const checking = process.argv[2] === "check";
const root = path.resolve((checking ? null : process.argv[2]) ?? path.join(path.dirname(fileURLToPath(import.meta.url)), ".."));
const log = path.join(root, ".runtime", "sources.jsonl");
const REPORT = /^projects[\\/][^\\/]+[\\/]research[\\/].+\.md$/i;
const BROWSER = /^mcp__(?:Claude_Browser|claude-in-chrome)__(navigate|preview_start|browser_batch)$/;

function normalize(text) {
  const url = new URL(text);
  let rest = url.pathname.replace(/\/+$/, "") + url.search;
  try { rest = decodeURIComponent(rest); } catch (error) { if (!(error instanceof URIError)) throw error; }
  return url.host.replace(/^www\./, "") + rest;
}

function webUrl(text) {
  if (typeof text !== "string") return null;
  const full = /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  return /^https?:/i.test(full) && URL.canParse(full) && new URL(full).hostname.includes(".") ? full : null;
}

function opened() {
  let text;
  try { text = fs.readFileSync(log, "utf8"); }
  catch (error) {
    if (error.code === "ENOENT") return new Set();
    throw error;
  }
  return new Set(text.split("\n").flatMap(line => {
    try { return [normalize(JSON.parse(line).url)]; } catch { return []; }
  }));
}

const NAVIGATE = "[navigate]";
const HTTP_ERROR = /HTTP status [45]\d\d/;
const SUCCESS = /"navOk":\s*true|(?:navigated to|opened) https?:\/\//i;
const LANDED = /(?:navigated to|opened) (https?:\/\/\S+)/i;
const FAILED = /Browser pane opened, but/i;
const loaded = block => SUCCESS.test(block) && !FAILED.test(block) && !HTTP_ERROR.test(block);

function texts(response) {
  if (typeof response === "string") return [response];
  if (Array.isArray(response)) return response.flatMap(texts);
  if (response?.content) return texts(response.content);
  return typeof response?.text === "string" ? [response.text] : [];
}

function samePage(a, b) {
  const [left, right] = [a, b].map(webUrl);
  return Boolean(left && right) && normalize(left) === normalize(right);
}

function batch(actions, blocks) {
  const urls = actions.filter(item => item.name?.endsWith("navigate")).map(item => item.input?.url);
  const results = blocks.filter(block => block.startsWith(NAVIGATE));
  if (blocks.some(block => !block.startsWith(NAVIGATE) && HTTP_ERROR.test(block))) return [];
  if (results.length === urls.length) return urls.filter((url, i) => loaded(results[i]));
  const landed = results.filter(loaded).map(block => LANDED.exec(block)?.[1]);
  return urls.filter(url => landed.some(found => samePage(found, url)));
}

function visited(input) {
  const { tool_name: tool, tool_input: args, tool_response: response } = input;
  if (tool === "WebFetch") return response?.code >= 200 && response.code < 300 ? [args.url] : [];
  const action = BROWSER.exec(tool)?.[1];
  if (!action) return [];
  const blocks = texts(response);
  if (action === "browser_batch") return batch(args.actions ?? [], blocks);
  return loaded(blocks.join("\n")) ? [args.url] : [];
}

const LINK = /(?:https?:\/\/|(?<![\w./\[-])www\.(?=[\p{L}\p{N}]))(?:(?!\]\()[^\s<>"`])+/giu;
const count = (text, char) => text.split(char).length - 1;

function balanced(url) {
  const end = [...url.matchAll(/[)\]}]/g)].find(({ 0: close, index }) => {
    const head = url.slice(0, index + 1);
    return count(head, close) > count(head, { ")": "(", "]": "[", "}": "{" }[close]);
  });
  return end ? url.slice(0, end.index) : url;
}

function link(found) {
  const forms = [found];
  while (".,;:!?*_~'|".includes(forms.at(-1).at(-1))) forms.push(forms.at(-1).slice(0, -1));
  const full = forms.map(form => /^www\./i.test(form) ? `https://${form}` : form);
  const local = URL.canParse(full.at(-1)) && !new URL(full.at(-1)).hostname.includes(".");
  return { shown: forms.at(-1), scheme: /^https?:/i.test(found), local, keys: full.filter(form => URL.canParse(form)).map(normalize) };
}

function links(text) {
  const pattern = new RegExp(LINK), found = [];
  for (let match; (match = pattern.exec(text)); ) {
    const url = balanced(match[0]);
    pattern.lastIndex = match.index + url.length;
    found.push(link(url));
  }
  return found;
}
const known = (found, set) => found.keys.some(key => set.has(key));

const blank = text => text.replace(/^[ \t]*(```|~~~)[\s\S]*?^[ \t]*\1[^\n]*$/gm, block => block.replace(/[^\n]/g, ""));
const mask = text => text.replace(/`[^`\n]*`/g, code => "x".repeat(code.length));

function sections(lines, title) {
  return lines.flatMap((line, start) => {
    if (/^##\s+(.*)$/.exec(line.trim())?.[1] !== title) return [];
    const end = lines.findIndex((next, i) => i > start && /^ {0,3}##? /.test(next));
    return [Array.from({ length: (end < 0 ? lines.length : end) - start - 1 }, (_, i) => start + 1 + i)];
  });
}

const separator = line => /^(?=.*\|)(?=.*-)[|:\- \t]+$/.test(line);
const unquote = line => line.replace(/^\s*(>\s?)+/, "");

function units(lines, indexes) {
  const found = [];
  let open = false, table = false;
  for (const i of indexes) {
    const line = unquote(lines[i]);
    const skipped = !line.trim() || /^\s*#{1,6}(\s|$)/.test(line) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line);
    if (skipped) { open = table = false; continue; }
    if (separator(line)) { open = false; table = true; continue; }
    if (line.includes("|") && separator(unquote(lines[i + 1] ?? ""))) { open = false; continue; }
    if (line.trim().startsWith("|") || (table && line.includes("|"))) { open = false; found.push([i]); continue; }
    table = false;
    if (open && !/^\s*([-*+]|\d+[.)])\s/.test(line)) found.at(-1).push(i);
    else found.push([i]);
    open = true;
  }
  return found;
}

const items = text => text.split(/^(?=[-*+] |[ \t]+[-*+] \[\d+\])/m).map(item => item.trim()).filter(item => /^[-*+] /.test(item));

function numbers(group) {
  return group.split(",").flatMap(part => {
    const [from, to = from] = part.split(/[-–~]/).map(Number);
    return to < from ? [from, to] : Array.from({ length: to - from + 1 }, (_, i) => from + i);
  }).map(String);
}

const DEFINITION = /^ {0,3}\[\d+\]:(?=[ \t]*https?:\/\/)/gim;
const cites = text => [...text.replace(DEFINITION, "").matchAll(/\[(\d{1,3}(?:\s*[,\-–~]\s*\d{1,3})*)\](?!\()/g)].flatMap(found => numbers(found[1]));

function readSources(list, seen) {
  const sources = new Map(), unread = new Set(), reported = new Set(), errors = [];
  for (const item of items(list)) {
    const number = /^[-*+] \[(\d+)\]/.exec(item)?.[1];
    if (!number) { errors.push(`출처는 '- [번호] 제목 - URL' 형식으로 쓴다: ${item.slice(0, 60)}`); continue; }
    const key = String(Number(number)), found = links(item), skip = item.includes("(미열람)");
    if (sources.has(key)) errors.push(`출처 [${key}] 번호가 겹친다.`);
    if (new Set(found.map(one => one.keys.at(-1) ?? one.shown)).size > 1) errors.push(`출처 [${key}]에 주소가 둘 이상이다. 항목을 나눈다.`);
    if (!found.some(one => one.scheme && !one.local) && !/\((직접 진술|로컬 파일)\)/.test(item)) errors.push(`출처 [${key}]에 http(s):// 주소가 없다. 주소를 쓰거나 '(직접 진술)', '(로컬 파일)' 중 하나로 표시한다. 점이 없는 호스트(localhost 등)는 주소로 치지 않는다.`);
    for (const one of found.filter(one => !one.local)) {
      if (skip) one.keys.forEach(page => unread.add(page));
      else if (!known(one, seen)) {
        errors.push(`출처 [${key}]을 연 기록이 없다: ${one.shown} (직접 열어 확인하거나 '(미열람)'으로 표시한다. 주소 뒤의 글은 띄어 쓴다)`);
        reported.add(one.shown);
      }
    }
    sources.set(key, !skip);
  }
  return { sources, unread, reported, errors };
}

function inspect(raw) {
  const text = raw.replace(/\r\n/g, "\n");
  const kept = blank(text).split("\n"), bare = mask(blank(text)).split("\n");
  const list = sections(bare, "출처"), facts = sections(bare, "확인한 사실"), errors = [];
  for (const [title, found] of [["확인한 사실", facts], ["출처", list]]) {
    if (!found.length) errors.push(`'## ${title}' 구간이 없다.`);
    if (found.length > 1) errors.push(`'## ${title}' 구간이 둘 이상이다. 하나로 합친다.`);
  }
  if (!list.length) return errors;
  const seen = opened(), listed = new Set(list.flat());
  const { sources, unread, reported, errors: wrong } = readSources(list.flat().map(i => kept[i]).join("\n"), seen);
  errors.push(...wrong);
  for (const one of links(text)) {
    if (one.local || known(one, seen) || known(one, unread) || reported.has(one.shown)) continue;
    errors.push(`연 기록이 없는 링크: ${one.shown} (직접 열어 확인하거나 '(미열람)' 출처로 적는다. 주소 뒤의 글은 띄어 쓴다)`);
    reported.add(one.shown);
  }
  const used = new Set(cites(bare.filter((_, i) => !listed.has(i)).join("\n")));
  for (const number of used) if (!sources.has(number)) errors.push(`본문의 [${number}]이 출처에 없다.`);
  for (const number of sources.keys()) if (!used.has(number)) errors.push(`출처 [${number}]을 본문에서 쓰지 않았다.`);
  for (const unit of facts.flatMap(indexes => units(bare, indexes))) {
    if (cites(unit.map(i => bare[i]).join("\n")).some(number => sources.get(number) !== false)) continue;
    errors.push(`확인한 사실에 직접 확인한 출처가 없다: ${kept[unit[0]].trim().slice(0, 60)}`);
  }
  return errors;
}

function report(file) {
  let errors;
  try { errors = inspect(fs.readFileSync(file, "utf8")); }
  catch (error) {
    process.stderr.write(`[research] ${path.basename(file)}: 검사하지 못했다: ${error.message}\n`);
    return 2;
  }
  if (!errors.length) return 0;
  process.stderr.write(`[research] ${path.basename(file)}: 고칠 것 ${errors.length}개\n${errors.slice(0, 15).map(error => `- ${error}`).join("\n")}\n`);
  return 1;
}

async function hook() {
  if (process.env.AGENTS_GUARD === "off") return;
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (input.hook_event_name !== "PostToolUse") return;
  if (["Write", "Edit", "MultiEdit"].includes(input.tool_name)) {
    const file = path.resolve(input.cwd ?? root, input.tool_input.file_path);
    if (REPORT.test(path.relative(root, file)) && report(file)) process.exitCode = 2;
    return;
  }
  const urls = visited(input).map(webUrl).filter(Boolean);
  if (!urls.length) return;
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.appendFileSync(log, urls.map(url => `${JSON.stringify({ ts: Date.now(), session: input.session_id, tool: input.tool_name, url })}\n`).join(""));
}

try {
  if (!checking) await hook();
  else if (!process.argv[3]) throw new Error("사용법: node scripts/research.mjs check <조사 문서>");
  else {
    process.exitCode = report(path.resolve(process.argv[3]));
    if (!process.exitCode) console.log("RESEARCH_OK");
  }
} catch (error) {
  process.stderr.write(`[research] ${error.message}\n`);
  process.exitCode = 1;
}
