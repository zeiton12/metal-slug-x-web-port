import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PKG_ROOT = path.resolve(HERE, "..");
export const SERVE_SCRIPT = path.join(PKG_ROOT, "ported", "serve.mjs");
export const pkg = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "package.json"), "utf8"));

export function stateDir() {
  if (process.env.MSX_STATE_DIR) return path.resolve(process.env.MSX_STATE_DIR);
  if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    return path.join(base, "msx");
  }
  const base = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
  return path.join(base, "msx");
}

export function getPaths() {
  const dir = stateDir();
  return {
    dir,
    pid: path.join(dir, "msx.pid"),
    log: path.join(dir, "msx.log"),
    config: path.join(dir, "msx.json"),
  };
}

export function ensureStateDir() {
  fs.mkdirSync(stateDir(), { recursive: true });
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return Boolean(e && e.code === "EPERM");
  }
}

export function readPid(file) {
  try {
    const n = Number(fs.readFileSync(file, "utf8").trim());
    return Number.isInteger(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

export function readConfig() {
  try {
    const o = JSON.parse(fs.readFileSync(getPaths().config, "utf8"));
    return o && typeof o === "object" ? o : {};
  } catch {
    return {};
  }
}

export function writeConfig(obj) {
  ensureStateDir();
  fs.writeFileSync(getPaths().config, JSON.stringify(obj, null, 2) + "\n");
}

export function readTail(file, lines = 20) {
  try {
    const arr = fs.readFileSync(file, "utf8").split(/\r?\n/);
    while (arr.length && arr[arr.length - 1] === "") arr.pop();
    return arr.slice(-lines).join("\n");
  } catch {
    return "";
  }
}

export function canBindPort(port, host) {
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

export function probeHttp(port, host = "127.0.0.1", timeout = 900) {
  return new Promise((resolve) => {
    const req = http.request(
      { host, port, path: "/", method: "HEAD", timeout },
      (res) => {
        res.resume();
        resolve(res.statusCode >= 200 && res.statusCode < 500);
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.on("error", () => resolve(false));
    req.end();
  });
}

export function localUrl(port) {
  return `http://127.0.0.1:${port}/`;
}

export function lanUrls(port) {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const a of ifs[name] || []) {
      if (a && a.family === "IPv4" && !a.internal) {
        out.push({ name, url: `http://${a.address}:${port}/` });
      }
    }
  }
  return out;
}

export function parsePort(v) {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

export function which(cmd) {
  const dirs = (process.env.PATH || "").split(path.delimiter);
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd", ".bat"] : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = path.join(dir, cmd + ext);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {}
    }
  }
  return null;
}
