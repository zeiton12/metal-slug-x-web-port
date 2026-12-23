// LAN multiplayer verification for the Metal Slug X web port.
//
//   node lan.mjs          (VERIFY_LAN_PORT=8097 by default; run `npm ci` first)
//
// Spawns serve.mjs, opens 4 independent browser clients plus a 5th client via the
// machine's LAN address, and checks: everyone appears in the player list, pressing
// START (click / Enter) boots + auto-hosts / auto-joins up to 4 players, all 4 run
// one lockstep input/state epoch (matching heartbeat, identical applyHash/count),
// frozen frames are byte-identical across all 4 canvases, 5th client sees ROOM FULL,
// host leave dissolves + resets guests, and the guests can re-host/re-join.
// Evidence (report.json + screenshots) is written to evidence/lan/.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { chromium } from "playwright-core";

const HERE = import.meta.dirname;
const PORT_DIR = path.dirname(HERE);
const OUT = path.join(HERE, "evidence", "lan");
const HTTP_PORT = Number(process.env.VERIFY_LAN_PORT || 8097);
const URL = `http://127.0.0.1:${HTTP_PORT}/`;
fs.mkdirSync(OUT, { recursive: true });
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const cands = [];
  const pw = path.join(process.env.LOCALAPPDATA || "", "ms-playwright");
  if (fs.existsSync(pw)) {
    for (const d of fs.readdirSync(pw).filter((n) => n.startsWith("chromium-")).sort().reverse()) {
      cands.push(path.join(pw, d, "chrome-win64", "chrome.exe"));
      cands.push(path.join(pw, d, "chrome-win", "chrome.exe"));
    }
  }
  cands.push("C:/Program Files/Google/Chrome/Application/chrome.exe");
  cands.push("C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe");
  for (const c of cands) if (fs.existsSync(c)) return c;
  throw new Error("No Chromium/Chrome executable found; set CHROME_PATH");
}

async function startServer() {
  const proc = spawn(process.execPath, [path.join(PORT_DIR, "serve.mjs"), String(HTTP_PORT)], { cwd: PORT_DIR, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  proc.stdout.on("data", (d) => { out += d; });
  proc.stderr.on("data", (d) => { out += d; });
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(URL + "index.html"); if (r.ok) return { proc, getLog: () => out }; } catch {}
    await sleep(100);
  }
  proc.kill();
  throw new Error("server did not start: " + out);
}

const server = await startServer();
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? "PASS " : "FAIL ") + name + (detail ? " :: " + detail : ""));
}
async function waitFor(fn, ms, label) {
  const t0 = Date.now();
  for (;;) {
    let v;
    try { v = await fn(); } catch (e) { v = false; }
    if (v) return v;
    if (Date.now() - t0 > ms) { console.log("TIMEOUT", label); return null; }
    await sleep(150);
  }
}

const browser = await chromium.launch({
  executablePath: findChrome(),
  headless: true,
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--autoplay-policy=no-user-gesture-required"],
});
const errs = {};
async function mk(name, url = URL) {
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 640 } });
  const page = await ctx.newPage();
  errs[name] = [];
  page.on("pageerror", (e) => { errs[name].push(e.message); console.log(`[${name}:pageerror] ${e.message}`); });
  page.on("console", (m) => { if (m.type() === "error") { const t = m.text(); if (!/invalid core option|not an error/i.test(t)) { errs[name].push(t); console.log(`[${name}:console.error] ${t.slice(0, 200)}`); } } else if (/\[lan\]/.test(m.text())) console.log(`[${name}] ${m.text().slice(0, 200)}`); });
  await page.goto(url, { waitUntil: "load", timeout: 60000 });
  return page;
}
const dump = (page) => page.evaluate(() => {
  const em = window.EJS_emulator;
  const lan = window.__msxLan ? window.__msxLan.state() : null;
  const sy = window.__msxLan && window.__msxLan.sync ? window.__msxLan.sync() : null;
  return {
    started: !!(em && em.started),
    isNetplay: !!(em && em.isNetplay),
    owner: !!(em && em.netplay && em.netplay.owner),
    name: window.__msxLan ? window.__msxLan.name() : null,
    pressed: window.__msxLan ? window.__msxLan.pressed() : null,
    sync: sy,
    you: lan ? lan.you : null,
    players: lan ? lan.players : null,
    room: lan ? lan.room : null,
    pending: lan ? lan.pendingHost : null,
    listText: document.getElementById("lan-list") ? document.getElementById("lan-list").innerText : "",
    status: document.getElementById("lan-status") ? document.getElementById("lan-status").textContent : "",
    readout: document.getElementById("scale-readout") ? document.getElementById("scale-readout").textContent : "",
  };
});

const p1 = await mk("p1"), p2 = await mk("p2"), p3 = await mk("p3"), p4 = await mk("p4");
// 1. all four appear in every player list before anyone presses Start
const lobby4 = await waitFor(async () => {
  const ds = await Promise.all([p1, p2, p3, p4].map(dump));
  return ds.every((d) => d.players && d.players.length === 4) ? ds : false;
}, 15000, "lobby 4 players");
check("4 connected pages all listed in every player list", !!lobby4, lobby4 ? lobby4[0].players.map((p) => `${p.name}@${p.ip}`).join(", ") : "");
await p1.screenshot({ path: `${OUT}/01-lobby-4-players.png` });

// 2. P1 clicks PRESS START -> boots, auto-creates host room
await p1.locator(".ejs_start_button").click();
await waitFor(() => p1.evaluate(() => window.EJS_emulator && window.EJS_emulator.started === true), 180000, "p1 started");
const p1Host = await waitFor(async () => { const d = await dump(p1); return d.isNetplay && d.owner && d.room && d.room.players.length === 1 && d.sync && d.sync.active; }, 20000, "p1 host room");
check("P1 PRESS START boots and auto-opens room as host", !!p1Host, p1Host ? JSON.stringify((await dump(p1)).room) : "");
console.log("P1 stage:", (await dump(p1)).readout);

// 3. P2, P3, P4 each press Enter on the landing page -> boot and auto-join
for (const [name, page, idx] of [["p2", p2, 1], ["p3", p3, 2], ["p4", p4, 3]]) {
  await page.keyboard.press("Enter");
  await waitFor(() => page.evaluate(() => window.EJS_emulator && window.EJS_emulator.started === true), 180000, name + " started");
  const joined = await waitFor(async () => {
    const d = await dump(page);
    return d.isNetplay && d.room && d.room.players.length === idx + 1 ? true : false;
  }, 30000, name + " joined");
  check(`Enter on ${name} boots and auto-joins room (${idx + 1} players)`, !!joined, joined ? JSON.stringify((await dump(page)).sync) : "");
}
const allActive = await waitFor(async () => {
  const ds = await Promise.all([p1, p2, p3, p4].map(dump));
  const ep = ds[0].sync.epoch;
  return ds.every((d) => d.sync && d.sync.active && d.sync.epoch === ep && d.sync.slots.length === 4) ? ds : false;
}, 30000, "all 4 active slots");
check("all 4 clients active in one lockstep epoch with slots [0,1,2,3]", !!allActive, allActive ? JSON.stringify({ epoch: allActive[0].sync.epoch, slots: allActive[0].sync.slots }) : "");
const room4 = allActive ? allActive[0].room : null;
check("lobby room lists 4 players", !!(room4 && room4.players.length === 4 && room4.max === 4), room4 ? JSON.stringify(room4) : "");

// 4. lockstep heartbeat (same applied input hash + count across all 4 slots)
const hb = await waitFor(async () => {
  const ds = await Promise.all([p1, p2, p3, p4].map(dump));
  const ep = ds[0].sync.epoch;
  return ds.every((d) => d.sync.active && d.sync.epoch === ep && d.sync.lastCheck && d.sync.lastCheck.match === true && d.sync.lastCheck.epoch === ep) ? ds : false;
}, 60000, "lockstep heartbeat");
check("lockstep heartbeat matches on all 4 clients (same applied-input hash chain)", !!hb, hb ? JSON.stringify({ frame: hb[0].sync.lastCheck.frame, epoch: hb[0].sync.epoch, applyHash: hb[0].sync.applyHash, applyCount: hb[0].sync.applyCount }) : "");

// hide EmulatorJS overlays for clean canvas comparisons
for (const pg of [p1, p2, p3, p4]) await pg.addStyleTag({ content: "#game > *:not(.ejs_canvas_parent) { visibility: hidden !important; }" });

// 5. gameplay inputs: host moves right (D), P2 joins in-game (Enter) + moves/fires (A+Z)
await p1.keyboard.down("d"); await sleep(450); await p1.keyboard.up("d"); await sleep(150);
await p2.keyboard.press("Enter"); await sleep(200);
await p2.keyboard.down("a"); await p2.keyboard.down("z"); await sleep(450); await p2.keyboard.up("z"); await p2.keyboard.up("a");
await sleep(200);
const beforeFreeze = await Promise.all([p1, p2, p3, p4].map(dump));
const stillActive = beforeFreeze.every((d) => d.sync.active && d.paused !== true);
check("all 4 still active after host + P2 inputs", stillActive, JSON.stringify(beforeFreeze.map((d) => ({ f: d.sync.framesRun, c: d.sync.applyCount, stalled: d.sync.stalled, active: d.sync.active }))));

// freeze all four at the same logical frame and compare canvases byte-for-byte
const at = await p1.evaluate(() => window.__msxLan.freeze(30));
const frozenAll = await waitFor(async () => {
  const ds = await Promise.all([p1, p2, p3, p4].map(dump));
  return ds.every((d) => d.sync.frozen && d.sync.framesRun === at) ? ds : false;
}, 30000, "all 4 frozen at frame " + at);
check("all 4 clients freeze at the exact same logical frame " + at, !!frozenAll, frozenAll ? JSON.stringify(frozenAll.map((d) => ({ f: d.sync.framesRun, c: d.sync.applyCount, h: d.sync.applyHash }))) : "");
if (frozenAll) {
  const sameCounts = frozenAll.every((d) => d.sync.applyCount === at && d.sync.applyHash === frozenAll[0].sync.applyHash);
  check("all 4 have identical applyCount and applyHash at freeze", sameCounts, `count=${frozenAll[0].sync.applyCount} hash=${frozenAll[0].sync.applyHash}`);
}
const shots = [];
for (let i = 0; i < 4; i++) {
  const pg = [p1, p2, p3, p4][i];
  const b = await pg.locator("canvas.ejs_canvas").screenshot({ path: `${OUT}/02-frozen-p${i + 1}.png` });
  shots.push(sha(b));
  await pg.screenshot({ path: `${OUT}/03-page-p${i + 1}.png` });
}
const allSame = shots.every((h) => h === shots[0]);
check("frozen canvases byte-identical across all 4 clients", allSame, shots.map((h) => h.slice(0, 12)).join(" "));

// 6. 5th client on the LAN: appears in player list, room is full so it cannot join
let lanIp = null;
for (const addrs of Object.values(os.networkInterfaces())) for (const a of addrs || []) if (a && a.family === "IPv4" && !a.internal && lanIp === null) lanIp = a.address;
const p5Url = lanIp ? `http://${lanIp}:${HTTP_PORT}/` : URL;
console.log("LAN address for 5th client:", p5Url);
const p5 = await mk("p5", p5Url);
const lobby5 = await waitFor(async () => {
  const ds = await Promise.all([p1, p5].map(dump));
  return ds.every((d) => d.players && d.players.length === 5) ? ds : false;
}, 15000, "lobby 5 players");
const p5Host = await p5.evaluate(() => location.host).catch(() => "");
check("5th connected client via LAN address (" + p5Url + ") appears in every player list", !!lobby5 && (!lanIp || p5Host === lanIp + ":" + HTTP_PORT), lobby5 ? "from " + p5Host + " -> " + lobby5[1].players.map((p) => p.name).join(", ") : "");
if (lobby5) {
  const l1 = lobby5[0], l5 = lobby5[1];
  check("room stays at 4/4 max and 5th is shown waiting (room full)", l1.room.players.length === 4 && l1.room.max === 4 && /ROOM FULL/i.test(l1.listText) && /ROOM FULL/i.test(l5.listText), JSON.stringify({ p1Row5: l1.listText.split("\n").slice(-1)[0], p5Status: l5.listText }));
}
await p1.screenshot({ path: `${OUT}/04-lobby-5th-room-full.png` });
await p5.screenshot({ path: `${OUT}/05-p5-room-full.png` });

// 7. host leaves -> room dissolves, guests reset, then re-host with P2 + P3 joins
await p1.context().close();
const awkwardGone = await waitFor(async () => {
  const ds = await Promise.all([p2, p3, p4].map(dump));
  return ds.every((d) => !d.isNetplay && d.room === null && d.pressed === false) ? ds : false;
}, 15000, "guests reset after host left");
check("host leave dissolves room; remaining guests reset to waiting", !!awkwardGone, awkwardGone ? JSON.stringify(awkwardGone.map((d) => ({ np: d.isNetplay, room: d.room, pressed: d.pressed }))) : "");

await p2.keyboard.press("Enter");
const rehost = await waitFor(async () => {
  const d = await dump(p2);
  return d.isNetplay && d.owner && d.room && d.room.players.length === 1 && d.room.players[0] === d.name ? d : false;
}, 20000, "p2 re-host");
check("P2 pressing Enter after host leave becomes new host", !!rehost, rehost ? JSON.stringify(rehost.room) : "");
await p3.keyboard.press("Enter");
const rejoin = await waitFor(async () => {
  const ds = await Promise.all([p2, p3].map(dump));
  const ep = ds[0].sync.epoch;
  return ds.every((d) => d.isNetplay && d.sync.active && d.sync.epoch === ep && d.sync.slots.length === 2) && ds[0].room && ds[0].room.players.length === 2 && ds[0].room.players[0] === ds[0].name ? ds : false;
}, 30000, "p3 joins new room");
check("P3 pressing Enter auto-joins the new room and lockstep restarts (2 active)", !!rejoin, rejoin ? JSON.stringify({ room: rejoin[0].room, epoch: rejoin[0].sync.epoch, slots: rejoin[0].sync.slots }) : "");

const allErrs = Object.entries(errs).flatMap(([k, v]) => v.map((e) => k + ": " + e));
check("no page errors/console errors on any client", allErrs.length === 0, allErrs.slice(0, 3).join(" | "));

const report = { url: URL, lanUrl: p5Url, serverLog: server.getLog(), finished: new Date().toISOString(), passed: results.every((r) => r.ok), results };
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 2));
console.log(`
${results.filter((r) => r.ok).length}/${results.length} checks passed — ${report.passed ? "ALL PASS" : "FAILURES"}`);
await browser.close();
server.proc.kill();
process.exit(report.passed ? 0 : 1);
