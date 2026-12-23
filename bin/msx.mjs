#!/usr/bin/env node
import { spawn } from "node:child_process";
import {
  PKG_ROOT,
  SERVE_SCRIPT,
  pkg,
  parsePort,
  readConfig,
} from "../lib/common.mjs";
import {
  getDaemonStatus,
  logsDaemon,
  startDaemon,
  statusDaemon,
  stopDaemon,
} from "../lib/daemon.mjs";
import {
  installService,
  logsSystemd,
  systemctlPassthrough,
  uninstallService,
  unitInstalled,
} from "../lib/systemd.mjs";

const BIN = "msx";

function usage() {
  console.log(`${pkg.name} ${pkg.version} — Metal Slug X - Web Port

Usage:
  ${BIN} serve [port] [--host HOST] [--open]       Run in the foreground
  ${BIN} start [--port PORT] [--host HOST] [--open] Start background daemon
  ${BIN} stop                                     Stop background daemon / service
  ${BIN} restart [--port PORT] [--host HOST]      Restart
  ${BIN} status                                   Show status (exit 0 running, 3 stopped)
  ${BIN} logs [--lines N] [--follow]              Show / follow logs
  ${BIN} service install [--port PORT] [--host HOST]
                                                  Install + start systemd unit (root, Linux)
  ${BIN} service uninstall                        Remove systemd unit (root, Linux)
  ${BIN} --version | --help

Environment:
  PORT, HOST                  Defaults: 8080, 0.0.0.0
  MSX_STATE_DIR               Daemon pid/log/config directory
  MSX_STRICT_PORT=1           Fail instead of picking the next free port

Examples:
  ${BIN} serve 8080 --open
  ${BIN} start --port 8080 --host 0.0.0.0
  sudo ${BIN} service install --port 8080
`);
}

function parseArgs(argv) {
  const out = { _: [], flags: {} };
  const takes = new Set(["port", "host", "lines"]);
  const bools = new Set(["open", "follow", "help", "version"]);
  const aliases = { p: "port", H: "host", n: "lines", f: "follow", h: "help", v: "version" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (!a.startsWith("-") || a === "-") {
      out._.push(a);
      continue;
    }
    let key;
    let val;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 0) {
        key = a.slice(2, eq);
        val = a.slice(eq + 1);
      } else {
        key = a.slice(2);
      }
    } else if (a.length === 2) {
      key = a[1];
    } else {
      out._.push(a);
      continue;
    }
    key = aliases[key] || key;
    if (bools.has(key)) {
      out.flags[key] = true;
    } else if (takes.has(key)) {
      if (val === undefined) val = argv[++i];
      if (val === undefined) throw new Error(`missing value for --${key}`);
      out.flags[key] = val;
    } else {
      throw new Error(`unknown option: ${a}`);
    }
  }
  return out;
}

function pickPort(flags, saved, envFirst = false) {
  const envPort = parsePort(process.env.PORT);
  const savedPort = parsePort(saved.port);
  if (flags.port !== undefined) {
    const p = parsePort(flags.port);
    if (!p) throw new Error(`invalid port: ${flags.port}`);
    return p;
  }
  if (envFirst) return envPort || savedPort || 8080;
  return savedPort || envPort || 8080;
}

function pickHost(flags, saved) {
  return flags.host || saved.host || process.env.HOST || "0.0.0.0";
}

function serveForeground(flags, positional) {
  let rawPort = flags.port !== undefined ? flags.port : positional[0] !== undefined ? positional[0] : process.env.PORT || 8080;
  const port = parsePort(rawPort);
  if (!port) {
    console.error(`msx: invalid port: ${rawPort}`);
    return 2;
  }
  const host = pickHost(flags, {});
  const args = [SERVE_SCRIPT, String(port)];
  if (flags.open) args.push("--open");
  const child = spawn(process.execPath, args, {
    cwd: PKG_ROOT,
    stdio: "inherit",
    env: { ...process.env, HOST: host, PORT: String(port) },
  });
  const forward = (sig) => {
    try {
      child.kill(sig);
    } catch {}
  };
  process.on("SIGINT", () => forward("SIGINT"));
  process.on("SIGTERM", () => forward("SIGTERM"));
  return new Promise((resolve) => {
    child.on("error", (e) => {
      console.error("msx serve: " + e.message);
      resolve(1);
    });
    child.on("exit", (code, signal) => resolve(code == null ? (signal ? 1 : 0) : code));
  });
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length) {
    usage();
    return 0;
  }
  if (argv[0] === "--version" || argv[0] === "-v" || argv[0] === "version") {
    console.log(pkg.version);
    return 0;
  }
  if (argv[0] === "--help" || argv[0] === "-h" || argv[0] === "help") {
    usage();
    return 0;
  }
  const cmd = argv.shift();
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (e) {
    console.error("msx: " + e.message);
    return 2;
  }
  if (parsed.flags.help) {
    usage();
    return 0;
  }
  if (parsed.flags.version) {
    console.log(pkg.version);
    return 0;
  }
  const flags = parsed.flags;
  const positional = parsed._;
  const saved = readConfig();
  const managed = unitInstalled() && process.platform === "linux";

  switch (cmd) {
    case "serve":
    case "run":
      return await serveForeground(flags, positional);

    case "start":
      if (managed) return systemctlPassthrough("start");
      return await startDaemon({ port: pickPort(flags, saved), host: pickHost(flags, saved), open: Boolean(flags.open) });

    case "stop":
      if (managed) return systemctlPassthrough("stop");
      return await stopDaemon();

    case "restart": {
      if (managed) return systemctlPassthrough("restart");
      const st = getDaemonStatus();
      if (st.running) {
        const rc = await stopDaemon();
        if (rc) return rc;
      }
      return await startDaemon({ port: pickPort(flags, saved), host: pickHost(flags, saved), open: Boolean(flags.open) });
    }

    case "status": {
      if (managed) {
        const rc = systemctlPassthrough("status", { allowFail: true });
        const port = pickPort(flags, saved);
        console.log(`  URL: ${"http://127.0.0.1:" + port}/`);
        console.log(`  Logs: msx logs [-f]`);
        return rc;
      }
      return await statusDaemon();
    }

    case "logs": {
      let lines = 50;
      if (flags.lines !== undefined) {
        lines = Number(flags.lines);
        if (!Number.isInteger(lines) || lines < 1) {
          console.error("msx: --lines must be a positive integer");
          return 2;
        }
      }
      if (managed) return await logsSystemd({ lines, follow: Boolean(flags.follow) });
      return await logsDaemon({ lines, follow: Boolean(flags.follow) });
    }

    case "service": {
      const sub = positional[0];
      if (sub === "install") {
        const port = pickPort(flags, saved);
        const host = pickHost(flags, saved);
        const st = getDaemonStatus();
        if (st.running) await stopDaemon();
        return await installService({ port, host });
      }
      if (sub === "uninstall" || sub === "remove") {
        return await uninstallService();
      }
      console.error("msx: usage: msx service install [--port PORT] [--host HOST] | msx service uninstall");
      return 2;
    }

    default:
      console.error(`msx: unknown command: ${cmd}`);
      usage();
      return 2;
  }
}

main()
  .then((code) => process.exit(code || 0))
  .catch((e) => {
    console.error("msx: " + String((e && e.stack) || e));
    process.exit(1);
  });
