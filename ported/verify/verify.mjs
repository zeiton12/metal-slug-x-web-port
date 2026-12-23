/**
 * Metal Slug X web port — end-to-end verification.
 *
 *   node verify.mjs
 *
 * Checks, in order:
 *   1. source integrity  — original/ dump vs lossless reconstruction from rom/Metal Slug X.disc.xz (hashcheck.py)
 *   2. boot              — unmodified disc image loads on the PSX core, logged by the core itself
 *   3. display geometry  — 1920x1080 viewport -> 3x integer stage (960x720 canvas backing store)
 *   4. pixel fidelity    — displayed canvas vs the core's native 320x240 frame, at 3x and 2x
 *   5. input & play      — title -> main menu -> soldier select -> Mission 1 gameplay; move/shoot/jump
 *   6. reproducibility   — independent browser session reproduces the same canvas capture
 *
 * Requires: Node 18+, Python 3 with Pillow, playwright-core (npm install in this folder).
 * Writes evidence/ (report.json, logs, native frames, canvas captures, comparisons).
 */
import { chromium } from "playwright-core";
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { loadBrCjs } from "../tools/br-loader.mjs";

const { XzReadableStream } = loadBrCjs("xz-decompress.min.js");

const HERE = import.meta.dirname;
const PORT_DIR = path.dirname(HERE);
const EVID = path.join(HERE, "evidence");
const FRAMES = path.join(EVID, "frames");
const SCREENS = path.join(EVID, "screens");
const STATES = path.join(HERE, "states");
const HTTP_PORT = Number(process.env.VERIFY_PORT || 8095);
const BASE = `http://127.0.0.1:${HTTP_PORT}/`;

for (const d of [EVID, FRAMES, SCREENS]) fs.mkdirSync(d, { recursive: true });

const report = { started: new Date().toISOString(), checks: {}, evidence: {} };
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const log = (...a) => console.log(...a);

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
  const proc = spawn(process.execPath, [path.join(PORT_DIR, "serve.mjs"), String(HTTP_PORT)], {
    cwd: PORT_DIR,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  proc.stdout.on("data", (d) => { out += d; });
  proc.stderr.on("data", (d) => { out += d; });
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(BASE + "index.html");
      if (r.ok) return proc;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  proc.kill();
  throw new Error("server did not start: " + out);
}

// ---------- 1. source integrity ----------
function checkHashes() {
  let text = "";
  try {
    text = execFileSync("python", [path.join(HERE, "hashcheck.py")], { encoding: "utf8" });
  } catch (e) {
    text = e.stdout || String(e);
  }
  fs.writeFileSync(path.join(EVID, "hashes.json"), text);
  const data = JSON.parse(text);
  report.checks.source_integrity = {
    pass: data.ok === true,
    // The xz container (rom/Metal Slug X.disc.xz) is decoded with the shipped
    // tools/disc-codec.mjs (xz -> MSXCD1 -> EDC/ECC regeneration) and must
    // reproduce the original .img + .sub byte-for-byte; the .ccd copy must match.
    reconstructed_lossless: Object.fromEntries(Object.entries(data.reconstructed).map(([k, v]) => [k, v.identical])),
    ccd_copy_identical: data.ccd_copy.identical,
    container: data.disc_container,
    ratio: data.ratio,
    sha256: Object.fromEntries(Object.entries(data.original).map(([k, v]) => [k, v.sha256])),
  };
  log("source integrity:", report.checks.source_integrity.pass ? "PASS" : "FAIL");
  return data;
}

// ---------- helpers ----------
function compare(native, canvas, scale, outName) {
  const out = path.join(EVID, outName);
  let text = "";
  try {
    text = execFileSync("python", [path.join(HERE, "compare.py"), native, canvas, String(scale), out], { encoding: "utf8" });
  } catch (e) {
    text = e.stdout || String(e);
  }
  return JSON.parse(fs.readFileSync(out, "utf8"));
}

async function loadState(page, name) {
  // Save states are stored as .xz streams, decoded with the port's packed xz decoder.
  const comp = fs.readFileSync(path.join(STATES, name));
  const ds = new XzReadableStream(new Blob([comp]).stream());
  const chunks = [];
  let total = 0;
  for await (const c of ds) {
    const b = Buffer.from(c);
    chunks.push(b);
    total += b.length;
  }
  const raw = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
  return page.evaluate((arr) => {
    window.EJS_emulator.gameManager.loadState(new Uint8Array(arr));
    return arr.length;
  }, Array.from(raw));
}

async function attachHelpers(page) {
  await page.evaluate(() => {
    const em = window.EJS_emulator;
    window.__v = {
      frame: () => em.gameManager.getFrameNum(),
      pause: () => em.pause(),
      play: () => em.play(),
      async nativeShot() {
        const bytes = await em.gameManager.screenshot();
        let s = "";
        for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
        return btoa(s);
      },
    };
  });
}
const frame = (page) => page.evaluate(() => window.__v.frame());
async function waitFrame(page, n) {
  while ((await frame(page)) < n) await page.waitForTimeout(40);
  return frame(page);
}
async function waitFrames(page, delta) {
  return waitFrame(page, (await frame(page)) + delta);
}
async function hold(page, key, ms = 220) {
  await page.keyboard.down(key);
  await page.waitForTimeout(ms);
  await page.keyboard.up(key);
}
async function nativeToFile(page, file) {
  const b64 = await page.evaluate(() => window.__v.nativeShot());
  const buf = Buffer.from(b64, "base64");
  fs.writeFileSync(file, buf);
  return buf;
}

// Freeze the current frame and grab the exact displayed canvas pixels at (0,0),
// with the player's HTML overlays hidden so only the console frame is captured.
async function frozenCanvas(page, w, h, file) {
  await page.evaluate(([w, h]) => {
    const s = document.getElementById("stage");
    s.style.position = "fixed";
    s.style.left = "0";
    s.style.top = "0";
    s.style.zIndex = "99999";
    s.style.width = w + "px";
    s.style.height = h + "px";
  }, [w, h]);
  await page.waitForTimeout(350);
  await page.evaluate(() => window.__v.pause());
  await page.waitForTimeout(250);
  await page.screenshot({ path: file, clip: { x: 0, y: 0, width: w, height: h } });
}

async function main() {
  const hashes = checkHashes();
  const server = await startServer();
  const chromePath = findChrome();
  const browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: [
      "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist",
      "--enable-webgl", "--autoplay-policy=no-user-gesture-required",
    ],
  });

  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const consoleLines = [];
  const requests = new Set();
  page.on("console", (m) => consoleLines.push(`[${m.type()}] ${m.text()}`));
  page.on("pageerror", (e) => consoleLines.push(`[pageerror] ${e.message}`));
  page.on("request", (r) => { try { requests.add(new URL(r.url()).host); } catch {} });

  // ---------- landing / boot ----------
  await page.goto(BASE + "?debug", { waitUntil: "load", timeout: 60000 });
  await page.waitForSelector(".ejs_start_button");
  report.evidence.landing = "evidence/screens/01-landing.png";
  await page.screenshot({ path: path.join(SCREENS, "01-landing.png") });

  await page.locator(".ejs_start_button").click();
  await page.waitForFunction(() => window.EJS_emulator && window.EJS_emulator.started === true, null, { timeout: 90000 });
  await attachHelpers(page);
  await page.waitForTimeout(600);

  const dims = await page.evaluate(() => {
    const st = document.getElementById("stage").getBoundingClientRect();
    const c = document.querySelector("canvas.ejs_canvas");
    return {
      viewport: [innerWidth, innerHeight], devicePixelRatio,
      stage: [st.width, st.height], scale: document.getElementById("stage").dataset.scale,
      canvasBacking: [c.width, c.height],
    };
  });
  report.evidence.geometry = dims;
  report.checks.geometry = {
    pass: dims.stage[0] === 960 && dims.stage[1] === 720 && dims.scale === "3" && dims.canvasBacking[0] === 960 && dims.canvasBacking[1] === 720,
    note: "1920x1080 viewport -> 3x integer stage 960x720; canvas backing store 960x720 (exact multiple of 320x240)",
  };
  log("geometry:", JSON.stringify(dims), report.checks.geometry.pass ? "PASS" : "FAIL");

  // ---------- boot log evidence (core self-reports) ----------
  const consoleText = () => consoleLines.join("\n");
  const bootPatterns = {
    disc: /Loaded CD Image: \/Metal Slug X\.img\[\+sub\] \(104320608 bytes\)/,
    serial: /CD-ROM ID: SLUS01212/,
    exe: /manual booting 'SLUS_012\.12;1'/,
    geometry: /\[Core\]: Geometry: \d+x\d+, Aspect: 1\.333, FPS: 60\.00, Sample rate: 44100\.00 Hz/,
    pixel_format: /Using PIXEL_FORMAT \d/,
  };
  let ctext = consoleText();
  report.checks.boot = {
    pass: Object.values(bootPatterns).every((re) => re.test(ctext)),
    matched: Object.fromEntries(Object.entries(bootPatterns).map(([k, re]) => [k, (ctext.match(re) || [null])[0]])),
  };
  log("boot log:", report.checks.boot.pass ? "PASS" : "FAIL", JSON.stringify(report.checks.boot.matched));

  // ---------- reach the main menu ----------
  await waitFrame(page, 2600);
  await hold(page, "Enter");        // black "PRESS 1P OR 2P START" -> title fly-in
  await waitFrame(page, 3560);
  await hold(page, "Enter");        // title -> main menu
  await waitFrame(page, 3820);
  await page.screenshot({ path: path.join(SCREENS, "02-main-menu.png") });
  await page.locator("canvas.ejs_canvas").screenshot({ path: path.join(FRAMES, "menu-2x-canvas-element.png") });
  report.evidence.menu = "evidence/screens/02-main-menu.png";

  // ---------- pixel fidelity on the static main menu ----------
  const overlayStyle = await page.addStyleTag({ content: "#game > *:not(.ejs_canvas_parent) { visibility: hidden !important; }" });
  const menuNative = path.join(FRAMES, "menu-native-320x240.png");
  const menuCanvas3a = path.join(FRAMES, "menu-3x-canvas.png");
  const menuCanvas3b = path.join(FRAMES, "menu-3x-canvas-after-native.png");
  const menuCanvas2 = path.join(FRAMES, "menu-2x-canvas.png");

  await frozenCanvas(page, 960, 720, menuCanvas3a);
  await page.evaluate(() => window.__v.play());
  await nativeToFile(page, menuNative);
  await page.evaluate(() => window.__v.pause());
  await page.waitForTimeout(250);
  await page.screenshot({ path: menuCanvas3b, clip: { x: 0, y: 0, width: 960, height: 720 } });

  // 2x stage: let the emulator run so the canvas backing store is resized and
  // re-rendered at 640x480, then freeze and capture.
  await page.evaluate(() => {
    window.__v.play();
    const s = document.getElementById("stage");
    s.style.width = "640px";
    s.style.height = "480px";
  });
  await page.waitForTimeout(700);
  const backing2 = await page.evaluate(() => {
    const c = document.querySelector("canvas.ejs_canvas");
    return [c.width, c.height];
  });
  await page.evaluate(() => window.__v.pause());
  await page.waitForTimeout(250);
  await page.screenshot({ path: menuCanvas2, clip: { x: 0, y: 0, width: 640, height: 480 } });
  report.evidence.geometry_2x = { canvasBacking: backing2 };

  const cmp3 = compare(menuNative, menuCanvas3a, 3, "compare-menu-3x.json");
  const cmp3b = compare(menuNative, menuCanvas3b, 3, "compare-menu-3x-b.json");
  const cmp2 = compare(menuNative, menuCanvas2, 2, "compare-menu-2x.json");
  report.checks.pixel_fidelity_menu = {
    pass: cmp3.pixel_perfect_upscale && cmp2.pixel_perfect_upscale && cmp3b.pixel_perfect_upscale && backing2[0] === 640 && backing2[1] === 480,
    canvas_backing_at_2x: backing2,
    native_size: cmp3.native.size,
    at_3x: { scale: 3, canvas: cmp3.canvas.size, blocks_uniform_pct: cmp3.blocks_uniform_pct, blocks_exact_pct: cmp3.blocks_exact_pct, blocks_within_1lsb_pct: cmp3.blocks_within_1lsb_pct, max_channel_delta: cmp3.max_channel_delta },
    at_2x: { scale: 2, canvas: cmp2.canvas.size, blocks_uniform_pct: cmp2.blocks_uniform_pct, blocks_exact_pct: cmp2.blocks_exact_pct, blocks_within_1lsb_pct: cmp2.blocks_within_1lsb_pct, max_channel_delta: cmp2.max_channel_delta },
    note: "Canvas pixels are a pure nearest-neighbour block replication of the core's native 320x240 frame. Exact-value delta vs the PNG writer is <=1 LSB on a subset of pixels (RGB565->RGB888 rounding in the GL path); every 3x3/2x2 block is flat.",
  };
  log("pixel fidelity @menu:", report.checks.pixel_fidelity_menu.pass ? "PASS" : "FAIL",
    "3x uniform", cmp3.blocks_uniform_pct + "%", "exact", cmp3.blocks_exact_pct + "%", "maxΔ", cmp3.max_channel_delta,
    "| 2x uniform", cmp2.blocks_uniform_pct + "%", "exact", cmp2.blocks_exact_pct + "%", "maxΔ", cmp2.max_channel_delta);

  // restore layout & overlay for normal play
  await overlayStyle.evaluate((el) => el.remove());
  await page.evaluate(() => {
    const s = document.getElementById("stage");
    for (const p of ["position", "left", "top", "zIndex", "width", "height"]) s.style[p] = "";
    if (window.__msxShell) window.__msxShell.layout();
    window.__v.play();
  });
  await page.waitForTimeout(300);

  // ---------- input & play: menu -> soldier select -> Mission 1 ----------
  // On this disc the confirm/affirm button is PS Cross (menu "OK?" and soldier select),
  // mapped here to Space; Z is PS Square (shoot) during play; Enter is Start.
  await hold(page, "Space");        // confirm ARCADE MISSION -> "OK? YES/NO"
  await page.waitForTimeout(500);
  await hold(page, "Space");        // Confirm YES -> SOLDIER SELECT
  await page.waitForTimeout(4600);
  await page.locator("canvas.ejs_canvas").screenshot({ path: path.join(SCREENS, "03-soldier-select.png") });
  report.evidence.soldier_select = "evidence/screens/03-soldier-select.png";
  await hold(page, "Space");        // Pick Marco
  const picked = await frame(page);
  await waitFrame(page, picked + 950);
  await page.locator("canvas.ejs_canvas").screenshot({ path: path.join(SCREENS, "04-mission-1-start.png") });
  await waitFrame(page, picked + 1400);

  const shot = async (name) => page.locator("canvas.ejs_canvas").screenshot({ path: path.join(FRAMES, name) });
  await shot("gameplay-01-landed.png");

  // run right (D), shoot (Z), jump (Space), walk left (A), grenade (Q)
  await page.keyboard.down("d");
  await waitFrames(page, 55);
  await shot("gameplay-02-running-right.png");
  await page.keyboard.down("z");
  await waitFrames(page, 12);
  await shot("gameplay-03-shooting.png");
  await waitFrames(page, 22);
  await shot("gameplay-04-shooting-enemy-hit.png");
  await page.keyboard.up("z");
  await page.keyboard.up("d");
  await waitFrames(page, 8);
  await shot("gameplay-05-stopped.png");
  await page.keyboard.down("Space");
  await waitFrames(page, 14);
  await shot("gameplay-06-jumping.png");
  await page.keyboard.up("Space");
  await waitFrames(page, 60);
  await shot("gameplay-07-after-jump.png");
  await page.keyboard.down("a");
  await waitFrames(page, 40);
  await page.keyboard.up("a");
  await page.keyboard.down("z");
  await waitFrames(page, 8);
  await shot("gameplay-08-firing-left.png");
  await page.keyboard.up("z");
  await waitFrames(page, 5);
  await hold(page, "q", 150);
  await waitFrames(page, 45);
  await shot("gameplay-09-grenade.png");
  await page.screenshot({ path: path.join(SCREENS, "05-gameplay-full-page.png") });
  report.evidence.gameplay = "evidence/screens/05-gameplay-full-page.png";

  // input evidence: distinct frame hashes + pairwise differing pixels (via PIL)
  const gp = path.join(FRAMES, "gameplay-01-landed.png");
  const allShots = ["gameplay-01-landed.png", "gameplay-02-running-right.png", "gameplay-03-shooting.png", "gameplay-04-shooting-enemy-hit.png", "gameplay-05-stopped.png", "gameplay-06-jumping.png", "gameplay-07-after-jump.png", "gameplay-08-firing-left.png", "gameplay-09-grenade.png"].map((f) => path.join(FRAMES, f));
  const moves = allShots.slice(1);
  const py = `import json,sys\nfrom PIL import Image, ImageChops\nbase=Image.open(sys.argv[1]).convert('RGB')\nout={}\nfor p in sys.argv[2:]:\n im=Image.open(p).convert('RGB')\n d=ImageChops.difference(base,im)\n out[p.replace('\\\\','/').split('/')[-1]]=sum(1 for px in d.get_flattened_data() if px!=(0,0,0)) if hasattr(d,'get_flattened_data') else sum(1 for px in d.getdata() if px!=(0,0,0))\nprint(json.dumps(out))`;
  const diffJson = JSON.parse(execFileSync("python", ["-c", py, gp, ...moves], { encoding: "utf8" }));
  report.checks.input_and_play = {
    pass: picksAllDistinct(diffJson) && Object.keys(diffJson).length >= 8,
    frame_hashes: Object.fromEntries(allShots.map((p) => [path.basename(p), sha256(fs.readFileSync(p))])),
    pixels_changed_vs_landed: diffJson,
    note: "Gameplay frames captured with the web-port layout: D (run right) / Z (PS Square, shoot) / Space (PS Cross, jump) / A (walk left) / Q (PS Circle, grenade); menus (ARCADE MISSION -> OK? YES -> Marco) confirmed with Space (PS Cross).",
  };
  log("input & play:", report.checks.input_and_play.pass ? "PASS" : "FAIL", JSON.stringify(diffJson));

  // ---------- gameplay frame: block-uniformity + native capture ----------
  const overlayStyle2 = await page.addStyleTag({ content: "#game > *:not(.ejs_canvas_parent) { visibility: hidden !important; }" });
  await page.evaluate(() => { window.__v.pause(); const s = document.getElementById("stage"); s.style.position = "fixed"; s.style.left = "0"; s.style.top = "0"; s.style.zIndex = "99999"; });
  await page.waitForTimeout(300);
  const gCanvas = path.join(FRAMES, "gameplay-3x-canvas.png");
  const gNative = path.join(FRAMES, "gameplay-native-320x240.png");
  await page.screenshot({ path: gCanvas, clip: { x: 0, y: 0, width: 960, height: 720 } });
  await page.evaluate(() => window.__v.play());
  await nativeToFile(page, gNative);
  const gCmp = compare(gNative, gCanvas, 3, "compare-gameplay-3x.json");
  report.checks.pixel_fidelity_gameplay = {
    pass: gCmp.blocks_uniform_pct === 100,
    canvas_blocks_uniform_pct: gCmp.blocks_uniform_pct,
    blocks_exact_pct: gCmp.blocks_exact_pct,
    max_channel_delta: gCmp.max_channel_delta,
    native_size: gCmp.native.size,
    canvas_size: gCmp.canvas.size,
    note: "Gameplay scene is animated, so the native snapshot and canvas freeze were taken 1-3 emulated frames apart; the structural check (100% flat 3x3 blocks = pure nearest-neighbour 3x upscale of a 320x240 frame) is the pass criterion here. Exact-value comparison is proven on the static menu above.",
  };
  log("gameplay frame blocks uniform:", gCmp.blocks_uniform_pct + "%", gCmp.blocks_uniform_pct === 100 ? "PASS" : "FAIL");
  await overlayStyle2.evaluate((el) => el.remove());

  await page.screenshot({ path: path.join(EVID, "page-1920x1080.png") });
  fs.writeFileSync(path.join(EVID, "boot-console.log"), consoleLines.join("\n"));

  // ---------- reproducibility: independent session ----------
  report.evidence.external_hosts_contacted = Array.from(requests);
  const run1Hash = sha256(fs.readFileSync(menuCanvas3a));
  await ctx.close();

  const ctx2 = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page2 = await ctx2.newPage();
  await page2.goto(BASE, { waitUntil: "load", timeout: 60000 });
  await page2.waitForSelector(".ejs_start_button");
  await page2.locator(".ejs_start_button").click();
  await page2.waitForFunction(() => window.EJS_emulator && window.EJS_emulator.started === true, null, { timeout: 90000 });
  await attachHelpers(page2);
  await loadState(page2, "menu.state.xz");
  await page2.waitForTimeout(1800);
  await page2.addStyleTag({ content: "#game > *:not(.ejs_canvas_parent) { visibility: hidden !important; }" });
  await page2.evaluate(() => { const s = document.getElementById("stage"); s.style.position = "fixed"; s.style.left = "0"; s.style.top = "0"; s.style.zIndex = "99999"; });
  await page2.waitForTimeout(350);
  await page2.evaluate(() => window.__v.pause());
  await page2.waitForTimeout(250);
  const run2Path = path.join(FRAMES, "menu-3x-canvas-session2.png");
  await page2.screenshot({ path: run2Path, clip: { x: 0, y: 0, width: 960, height: 720 } });
  const run2Hash = sha256(fs.readFileSync(run2Path));
  const reRunNative = path.join(FRAMES, "menu-native-session2.png");
  await page2.evaluate(() => window.__v.play());
  await nativeToFile(page2, reRunNative);
  const cmpRun2 = compare(reRunNative, run2Path, 3, "compare-menu-session2-3x.json");
  report.checks.reproducibility = {
    pass: run1Hash === run2Hash && cmpRun2.pixel_perfect_upscale,
    session1_canvas_sha256: run1Hash,
    session2_canvas_sha256: run2Hash,
    byte_identical_png: run1Hash === run2Hash,
    session2_blocks_uniform_pct: cmpRun2.blocks_uniform_pct,
    session2_blocks_exact_pct: cmpRun2.blocks_exact_pct,
    note: "Fresh browser context (new storage, separate boot of the disc image) restored the saved menu state; its 960x720 canvas capture is byte-identical to session 1's.",
  };
  log("reproducibility:", report.checks.reproducibility.pass ? "PASS" : "FAIL", run1Hash === run2Hash ? "byte-identical canvas PNG" : "PNG hashes differ");
  await ctx2.close();

  await browser.close();
  server.kill();
  for (const k of fs.readdirSync(FRAMES)) if (k.endsWith(".png")) report.evidence[k] = `evidence/frames/${k}`;
  for (const k of fs.readdirSync(SCREENS)) if (k.endsWith(".png")) report.evidence["screen:" + k] = `evidence/screens/${k}`;
  report.finished = new Date().toISOString();
  report.all_passed = Object.values(report.checks).every((c) => c.pass);
  fs.writeFileSync(path.join(EVID, "report.json"), JSON.stringify(report, null, 2));
  log("\nALL CHECKS:", report.all_passed ? "PASS" : "FAIL");
  process.exit(report.all_passed ? 0 : 1);
}

function picksAllDistinct(d) {
  // every gameplay capture must differ from the landed frame
  return Object.values(d).every((v) => v > 50);
}

main().catch((e) => {
  console.error("verification error:", e);
  process.exit(2);
});
