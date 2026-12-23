import fs from "node:fs";
import { spawnSync } from "node:child_process";
import {
  PKG_ROOT,
  SERVE_SCRIPT,
  canBindPort,
  getPaths,
  lanUrls,
  localUrl,
  pkg,
  sleep,
  which,
  writeConfig,
} from "./common.mjs";

export const UNIT_NAME = "msx.service";
export const UNIT_PATH = "/etc/systemd/system/msx.service";

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.error) return 127;
  return r.status == null ? 1 : r.status;
}

function q(s) {
  return `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function systemdAvailable() {
  return process.platform === "linux" && fs.existsSync("/run/systemd/system") && Boolean(which("systemctl"));
}

export function unitInstalled() {
  return process.platform === "linux" && fs.existsSync(UNIT_PATH);
}

export function systemctlPassthrough(action, opts = {}) {
  if (!which("systemctl")) {
    console.error("msx: systemctl not found on this system");
    return 1;
  }
  const r = spawnSync("systemctl", [action, UNIT_NAME], { stdio: "inherit" });
  const code = r.error ? 1 : r.status == null ? 1 : r.status;
  if (r.error) console.error("msx: could not run systemctl: " + r.error.message);
  if (code !== 0 && !opts.allowFail && process.getuid && process.getuid() !== 0) {
    console.error(`msx: systemctl ${action} ${UNIT_NAME} failed — try: sudo msx ${action}`);
  }
  return code;
}

export async function logsSystemd(opts = {}) {
  if (!which("journalctl")) {
    console.error("msx: journalctl not found; systemd logs unavailable");
    return 1;
  }
  const args = ["-u", UNIT_NAME, "-n", String(opts.lines || 50), "--no-pager"];
  if (opts.follow) args.push("-f");
  const r = spawnSync("journalctl", args, { stdio: "inherit" });
  if (r.error) {
    console.error("msx: could not run journalctl: " + r.error.message);
    return 1;
  }
  return r.status == null ? 1 : r.status;
}

export async function installService({ port, host }) {
  if (process.platform !== "linux") {
    console.error("msx service install is only supported on Linux (systemd)");
    return 1;
  }
  if (process.getuid && process.getuid() !== 0) {
    console.error("Run as root: sudo msx service install");
    return 1;
  }
  if (!which("systemctl")) {
    console.error("systemctl not found; use 'msx start' to run the background daemon instead");
    return 1;
  }
  if (!(await canBindPort(port, host))) {
    console.error(`msx service install: port ${port} is already in use on ${host}`);
    return 1;
  }
  const unit = [
    "[Unit]",
    `Description=Metal Slug X - Web Port (${pkg.version})`,
    "After=network-online.target",
    "Wants=network-online.target",
    "",
    "[Service]",
    "Type=simple",
    `WorkingDirectory=${PKG_ROOT}`,
    `Environment=HOST=${host}`,
    `Environment=PORT=${port}`,
    "Environment=MSX_STRICT_PORT=1",
    `ExecStart=${q(process.execPath)} ${q(SERVE_SCRIPT)} ${port}`,
    "Restart=on-failure",
    "RestartSec=2",
    "KillSignal=SIGTERM",
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
  const cleanup = () => {
    try {
      if (which("systemctl")) run("systemctl", ["disable", "--now", UNIT_NAME], { stdio: "ignore" });
    } catch {}
    try {
      fs.unlinkSync(UNIT_PATH);
    } catch {}
    try {
      if (which("systemctl")) {
        run("systemctl", ["daemon-reload"], { stdio: "ignore" });
        run("systemctl", ["reset-failed", UNIT_NAME], { stdio: "ignore" });
      }
    } catch {}
  };
  fs.writeFileSync(UNIT_PATH, unit, { encoding: "utf8", mode: 0o644 });
  let rc = run("systemctl", ["daemon-reload"]);
  if (rc) {
    cleanup();
    return rc;
  }
  rc = run("systemctl", ["enable", UNIT_NAME]);
  if (rc) {
    cleanup();
    return rc;
  }
  rc = run("systemctl", ["restart", UNIT_NAME]);
  if (rc) {
    cleanup();
    return rc;
  }
  await sleep(1200);
  const active = spawnSync("systemctl", ["is-active", "--quiet", UNIT_NAME]);
  if (active.status !== 0) {
    console.error(`msx: ${UNIT_NAME} did not become active`);
    spawnSync("journalctl", ["-u", UNIT_NAME, "-n", "30", "--no-pager"], { stdio: "inherit" });
    cleanup();
    return 1;
  }
  writeConfig({ port, host, manager: "systemd", startedAt: new Date().toISOString() });
  console.log(`Metal Slug X - Web Port service installed and running (${UNIT_NAME})`);
  console.log(`  Local: ${localUrl(port)}`);
  if (!(host === "127.0.0.1" || host === "localhost" || host === "::1" || /^127\./.test(host))) {
    for (const u of lanUrls(port)) console.log(`  LAN (${u.name}): ${u.url}`);
  }
  console.log(`  Control: msx stop | msx start | msx restart | msx status | msx logs -f`);
  console.log(`  Boot: enabled (starts automatically)`);
  return 0;
}

export async function uninstallService() {
  if (process.platform !== "linux") {
    console.error("msx service uninstall is only supported on Linux (systemd)");
    return 1;
  }
  if (process.getuid && process.getuid() !== 0) {
    console.error("Run as root: sudo msx service uninstall");
    return 1;
  }
  if (!fs.existsSync(UNIT_PATH)) {
    console.log("msx: service is not installed");
    return 0;
  }
  if (which("systemctl")) {
    run("systemctl", ["disable", "--now", UNIT_NAME]);
  }
  try {
    fs.unlinkSync(UNIT_PATH);
  } catch {}
  if (which("systemctl")) {
    run("systemctl", ["daemon-reload"]);
    run("systemctl", ["reset-failed", UNIT_NAME]);
  }
  console.log(`Metal Slug X - Web Port service removed (${UNIT_NAME})`);
  return 0;
}
