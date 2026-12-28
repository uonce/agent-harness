import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [dir, chrome = "C:/Program Files/Google/Chrome/Application/chrome.exe"] = process.argv.slice(2);
fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
const T = Date.now() - 3600000;
const lead = (s, sec, event) => ({ ts: T + sec * 1000, event, session: s, id: s, parent_id: null, phase: "plan", role: "lead", tool: "claude", model: "opus", task: `세션 ${s}`, status: "running", duration_ms: null, tokens: null, note: "" });
const run = (s, id, phase, a, b) => [["SubagentStart", a], ...(b == null ? [] : [["SubagentStop", b]])].map(([event, sec]) => ({ ts: T + sec * 1000, event, session: s, id: `${s}-${id}`, parent_id: s, phase, role: phase === "review" ? "reviewer" : "executor", tool: "claude", model: "sonnet", task: `작업 ${id}`, status: event === "SubagentStop" ? "done" : "running", duration_ms: event === "SubagentStop" ? (b - a) * 1000 : null, tokens: null, note: "" }));
const mixed = s => [lead(s, 0, "SessionStart"), ...run(s, "a", "execute", 1, 5), ...run(s, "b", "execute", 6, 9), ...run(s, "r1", "review", 10, 12), ...run(s, "c", "execute", 20, 40), ...run(s, "r2", "review", 20, 30), ...run(s, "d", "execute", 50, 60), ...run(s, "e", "execute", 61, 70), ...run(s, "r3", "review", 71, 80)];
const scenes = {
  "실제 기록과 같은 구성": { direct: 1, events: mixed("S") },
  "직접 리뷰 2개": { direct: 2, events: [lead("S", 0, "SessionStart"), ...run("S", "r1", "review", 1, 2), ...run("S", "r2", "review", 3, 4), ...run("S", "a", "execute", 5, 9), ...run("S", "b", "execute", 5, 9)] },
  "실행 중 직접 리뷰": { direct: 1, running: 1, events: [lead("S", 0, "SessionStart"), ...run("S", "a", "execute", 1, null), ...run("S", "r1", "review", 2, null)] },
  "워커 없는 세션": { direct: 1, events: [lead("S", 0, "SessionStart"), ...run("S", "r1", "review", 1, 2)] },
  "전체 세션 보기": { direct: 2, all: true, events: [...mixed("A"), ...mixed("B").map(e => ({ ...e, ts: e.ts + 200000 }))] },
};
const page = path.join(dir, "status.html"), profile = path.join(dir, "profile");
fs.copyFileSync(path.join(root, "scripts/status.template.html"), page);
const proc = spawn(chrome, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"], { stdio: "ignore" });
const sleep = ms => new Promise(r => setTimeout(r, ms));
let port; for (let i = 0; i < 75 && !port; i++) { await sleep(200); try { port = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch {} }
if (!port) { proc.kill(); throw new Error("Chrome을 시작하지 못함"); }
const target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === "page");
const ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
let seq = 0, errors = []; const wait = new Map();
ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) { wait.get(d.id)(d); wait.delete(d.id); } if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description); };
const send = (method, params = {}) => new Promise(r => { wait.set(++seq, r); ws.send(JSON.stringify({ id: seq, method, params })); });
const inspect = () => {
  const cards = [...document.querySelectorAll(".node")].map(n => ({ tag: n.querySelector("b").textContent, id: n.dataset.id, x: n.offsetLeft, y: n.offsetTop, w: n.offsetWidth, h: n.offsetHeight }));
  const holds = (c, p, m) => p.x > c.x + m && p.x < c.x + c.w - m && p.y > c.y + m && p.y < c.y + c.h - m, problems = [], lanes = [];
  const columns = [...new Set(cards.map(c => c.x))].sort((a, b) => a - b), mid = 408 + 136;
  let direct = 0, running = 0;
  for (const edge of document.querySelectorAll(".edge")) {
    const size = edge.getTotalLength(), points = Array.from({ length: 401 }, (_, i) => edge.getPointAtLength(size * i / 400));
    const near = p => cards.find(c => p.x >= c.x - 8 && p.x <= c.x + c.w + 8 && p.y >= c.y - 8 && p.y <= c.y + c.h + 8), from = near(points[0]), to = near(points.at(-1));
    if (!from || !to) { problems.push("끝점이 카드에 닿지 않음"); continue; }
    if (from.tag[0] === "L" && to.tag[0] === "R") { direct++; if (getComputedStyle(edge).animationName === "flow") running++; lanes.push({ lead: from.id, y: points.reduce((a, b) => Math.abs(a.x - mid) < Math.abs(b.x - mid) ? a : b).y }); }
    for (const c of cards) if (points.some(p => holds(c, p, 2))) problems.push(`${from.tag}->${to.tag} 선이 ${c.tag} 카드를 지나감`);
  }
  for (const l of document.querySelectorAll(".label")) { const w = l.offsetWidth, h = l.offsetHeight, x = l.offsetLeft - w / 2, y = l.offsetTop - h / 2; for (const c of cards) if (x < c.x + c.w && x + w > c.x && y < c.y + c.h && y + h > c.y) problems.push(`라벨 "${l.textContent}"이 ${c.tag} 카드와 겹침`); }
  lanes.forEach((a, i) => lanes.slice(i + 1).forEach(b => { if (a.lead === b.lead && Math.abs(a.y - b.y) < 8) problems.push("직접 연결선끼리 같은 통로를 씀"); }));
  return { direct, running, problems, columns };
};
let failed = 0;
for (const m of ["Page", "Runtime"]) await send(`${m}.enable`);
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 860, deviceScaleFactor: 1, mobile: false });
for (const [name, scene] of Object.entries(scenes)) {
  errors = [];
  fs.writeFileSync(path.join(dir, "status-data.js"), `window.AGENT_META={published:${Date.now()},totals:null};\nwindow.AGENT_EVENTS=${JSON.stringify(scene.events)};`);
  await send("Page.navigate", { url: pathToFileURL(page).href }); await sleep(900);
  if (scene.all) { await send("Runtime.evaluate", { expression: `(() => { const s = document.getElementById("session"); s.value = "*"; s.dispatchEvent(new Event("change")); })()` }); await sleep(200); }
  const r = await send("Runtime.evaluate", { expression: `(${inspect})()`, returnByValue: true }), v = r.result.result.value ?? { problems: [r.result.exceptionDetails?.exception?.description] };
  if (v.direct !== scene.direct) v.problems.push(`직접 연결 ${v.direct}개 (기대 ${scene.direct})`);
  if (scene.running && v.running !== scene.running) v.problems.push("실행 중 애니메이션 없음");
  v.problems.push(...errors);
  fs.writeFileSync(path.join(dir, `${Object.keys(scenes).indexOf(name) + 1}.png`), Buffer.from((await send("Page.captureScreenshot")).result.data, "base64"));
  if (v.problems.length) failed++;
  console.log(v.problems.length ? `FAIL ${name}: ${[...new Set(v.problems)].join(" / ")}` : `ok   ${name}`);
}
await Promise.race([send("Browser.close"), sleep(2000)]); proc.kill();
console.log(failed ? `RENDER_FAILED ${failed}` : "RENDER_OK");
process.exit(failed ? 1 : 0);
