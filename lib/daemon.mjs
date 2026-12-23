import fs from "node:fs";
import net from "node:net";
import { spawn } from "node:child_process";
import {
  PKG_ROOT,
  SERVE_SCRIPT,
  ensureStateDir,
  getPaths,
  isAlive,
  lanUrls,
  localUrl,
  parsePort,
  probeHttp,
  readConfig,
  readPid,
  readTail,
  sleep,
  writeConfig,
} from "./common.mjs";

function canBindPort(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once("error", () => resolve(false));
    srv.once("listening", () => srv.close(() => resolve(true)));
    try {
      srv.listen({ port, host, exclusive: true });
    } catch {
      resolve(false);
    }
  });
}

function isLoopback(host) {
  return !host || host === "localhost" || host === "::1" || /^127\./.test(host);
}

function pidIsOurs(pid) {
  if (process.platform !== "linux") return true;
  try {
    const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
    return cmd.includes("serve.mjs");
  } catch {
    return false;
  }
}

export function getDaemonStatus() {
  const paths = getPaths();
  const pid = readPid(paths.pid);
  if (!pid) return { running: false };
  if (!isAlive(pid)) return { running: false, stale: true, pid };
  if (!pidIsOurs(pid)) return { running: false, stale: true, pid, foreign: true };
  return { running: true, pid, config: readConfig() };
}

export async function startDaemon(opts = {}) {
  const paths = getPaths();
  const saved = readConfig();
  const savedPort = parsePort(saved.port);
  const envPort = parsePort(process.env.PORT);
  const port = opts.port != null ? opts.port : savedPort || envPort || 8080;
  const host = opts.host || saved.host || process.env.HOST || "0.0.0.0";

  const st = getDaemonStatus();
  if (st.running) {
    const p = parsePort(st.config && st.config.port) || port;
    console.log(`Metal Slug X - Web Port already running (pid ${st.pid})`);
    console.log(`  Local: ${localUrl(p)}`);
    return 0;
  }
  if (st.stale) {
    try {
      fs.unlinkSync(paths.pid);
    } catch {}
  }

  if (!(await canBindPort(port, host))) {
    console.error(`msx start: port ${port} is already in use on ${host}`);
    return 1;
  }

  ensureStateDir();
  fs.appendFileSync(
    paths.log,
    `\n--- msx start ${new Date().toISOString()} port=${port} host=${host} ---\n`
  );
  const logStart = fs.statSync(paths.log).size;
  const outFd = fs.openSync(paths.log, "a");
  const args = [SERVE_SCRIPT, String(port)];
  if (opts.open) args.push("--open");
  let spawnErr = null;
  const child = spawn(process.execPath, args, {
    cwd: PKG_ROOT,
    env: { ...process.env, HOST: host, PORT: String(port), MSX_STRICT_PORT: "1" },
    detached: true,
    stdio: ["ignore", outFd, outFd],
    windowsHide: true,
  });
  child.on("error", (e) => {
    spawnErr = e;
  });
  fs.closeSync(outFd);
  if (child.pid) fs.writeFileSync(paths.pid, String(child.pid) + "\n");
  child.unref();

  let ready = false;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (spawnErr) break;
    const pid = readPid(paths.pid);
    if (!pid || !isAlive(pid)) break;
    let fresh = "";
    try {
      fresh = fs.readFileSync(paths.log, "utf8").slice(logStart);
    } catch {}
    if (fresh.includes("Cannot start server on port")) break;
    if (fresh.includes("Metal Slug X web port:") && (await probeHttp(port))) {
      ready = true;
      break;
    }
    await sleep(150);
  }

  if (!ready) {
    const pid = readPid(paths.pid);
    if (pid && isAlive(pid) && pidIsOurs(pid)) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
    }
    try {
      fs.unlinkSync(paths.pid);
    } catch {}
    console.error(`msx start: server failed to become ready on port ${port}`);
    if (spawnErr) console.error(String(spawnErr.message || spawnErr));
    const tail = readTail(paths.log, 25);
    if (tail) console.error("--- log tail ---\n" + tail);
    return 1;
  }

  const pid = readPid(paths.pid);
  writeConfig({ port, host, pid, startedAt: new Date().toISOString(), manager: "daemon" });
  console.log(`Metal Slug X - Web Port running (pid ${pid})`);
  console.log(`  Local: ${localUrl(port)}`);
  if (!isLoopback(host)) {
    for (const u of lanUrls(port)) console.log(`  LAN (${u.name}): ${u.url}`);
  }
  console.log(`  Logs:  ${paths.log}`);
  console.log(`  Stop:  msx stop`);
  return 0;
}

export async function stopDaemon() {
  const paths = getPaths();
  const pid = readPid(paths.pid);
  if (!pid) {
    console.log("msx: not running");
    return 0;
  }
  if (!isAlive(pid)) {
    try {
      fs.unlinkSync(paths.pid);
    } catch {}
    console.log("msx: not running (removed stale pid file)");
    return 0;
  }
  if (!pidIsOurs(pid)) {
    try {
      fs.unlinkSync(paths.pid);
    } catch {}
    console.log(`msx: pid ${pid} is not the server; removed stale pid file`);
    return 1;
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch (e) {
    console.error(`msx stop: ${e.message}`);
    return 1;
  }
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) break;
    await sleep(100);
  }
  if (isAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
    await sleep(200);
  }
  try {
    fs.unlinkSync(paths.pid);
  } catch {}
  console.log(`Metal Slug X - Web Port stopped (pid ${pid})`);
  return 0;
}

export async function statusDaemon() {
  const st = getDaemonStatus();
  if (!st.running) {
    if (st.stale) {
      console.log(`msx: not running (stale pid ${st.pid}${st.foreign ? " — not the server" : ""})`);
    } else {
      console.log("msx: not running");
    }
    return 3;
  }
  const cfg = st.config || {};
  const port = parsePort(cfg.port) || 8080;
  const ok = await probeHttp(port);
  console.log(`Metal Slug X - Web Port is running (pid ${st.pid}, port ${port})`);
  console.log(`  Local: ${localUrl(port)}`);
  if (!isLoopback(cfg.host)) {
    for (const u of lanUrls(port)) console.log(`  LAN (${u.name}): ${u.url}`);
  }
  if (cfg.startedAt) console.log(`  Started: ${cfg.startedAt}`);
  console.log(`  HTTP:  ${ok ? "reachable" : "NOT responding"}`);
  if (cfg.log !== false) console.log(`  Logs:  ${getPaths().log}`);
  return ok ? 0 : 1;
}

export async function logsDaemon(opts = {}) {
  const paths = getPaths();
  const log = paths.log;
  const lines = opts.lines || 50;
  if (!fs.existsSync(log)) {
    console.log(`msx: no log file yet (${log})`);
    if (!opts.follow) return 0;
  } else {
    const text = fs.readFileSync(log, "utf8").split(/\r?\n/);
    while (text.length && text[text.length - 1] === "") text.pop();
    for (const line of text.slice(-lines)) console.log(line);
  }
  if (!opts.follow) return 0;
  console.log(`-- following ${log} — Ctrl+C to exit --`);
  let size = fs.existsSync(log) ? fs.statSync(log).size : 0;
  for (;;) {
    await sleep(400);
    let st;
    try {
      st = fs.statSync(log);
    } catch {
      continue;
    }
    if (st.size < size) size = st.size;
    if (st.size > size) {
      const len = st.size - size;
      const buf = Buffer.alloc(len);
      const fd = fs.openSync(log, "r");
      try {
        fs.readSync(fd, buf, 0, len, size);
      } finally {
        fs.closeSync(fd);
      }
      process.stdout.write(buf);
      size = st.size;
    }
  }
}
