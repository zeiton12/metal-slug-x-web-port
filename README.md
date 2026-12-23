# Metal Slug X - Web Port

Metal Slug X (PlayStation, SLUS-012.12) running in the browser from the unmodified
original disc image, served by a **zero-dependency Node.js** server with LAN/netplay
multiplayer and service commands for Linux servers.

![Node](https://img.shields.io/badge/node-%3E%3D18-339933) ![deps](https://img.shields.io/badge/dependencies-0-brightgreen)

## Install

```bash
npm install -g metal-slug-x-web-port
msx --version
```

Requires **Node.js 18+** and a modern browser (WebGL2 + WASM). The package has no
npm dependencies.

### Install on a Linux VPS (one command)

```bash
curl -fsSL https://raw.githubusercontent.com/zeiton12/metal-slug-x-web-port/main/install.sh | sudo bash
```

Options: `--port 8080`, `--host 0.0.0.0`, `--no-service`.
The script installs Node 20 if missing (Debian/Ubuntu/RHEL family), installs the npm
package globally, then installs and starts the `msx.service` systemd unit.

Or do it manually:

```bash
npm install -g metal-slug-x-web-port
sudo msx service install --port 8080 --host 0.0.0.0
# firewall / cloud security group: allow TCP 8080
```

Open `http://<vps-ip>:8080/`. Press **Enter** (or click **PRESS START**) to boot.
The service starts automatically on reboot.

## Commands

| Command | Description |
| --- | --- |
| `msx serve [port] [--host H] [--open]` | Run the server in the foreground |
| `msx start [--port 8080] [--host 0.0.0.0] [--open]` | Start as a background daemon (pidfile + log) |
| `msx stop` | Stop the daemon / systemd service |
| `msx restart [--port PORT] [--host HOST]` | Restart |
| `msx status` | Status (exit `0` running, `3` stopped) |
| `msx logs [--lines 50] [--follow]` | Show / follow logs (`journalctl` under systemd) |
| `sudo msx service install [--port 8080] [--host 0.0.0.0]` | Install + enable + start `msx.service` (systemd) |
| `sudo msx service uninstall` | Disable and remove `msx.service` |

When a systemd unit is installed, `start/stop/restart/status/logs` delegate to
`systemctl`/`journalctl`.

Daemon state lives in `${XDG_STATE_HOME:-~/.local/state}/msx/` (`msx.pid`, `msx.log`,
`msx.json`; `%LOCALAPPDATA%\msx` on Windows). Override with `MSX_STATE_DIR`.

Environment: `PORT` (default `8080`), `HOST` (default `0.0.0.0`), `MSX_STRICT_PORT=1`
(fail if the port is busy instead of trying the next port; always set under daemon/systemd).

## Controls

| Action | Key | PlayStation |
| --- | --- | --- |
| Move / aim up / crouch | **W A S D** | D-pad |
| Shoot | **Z** | □ Square |
| Jump / confirm | **Space** | ✕ Cross |
| Grenade | **Q** | ○ Circle |
| Start | **Enter** | START |
| L1 / R1 / L2 / R2 | **1 / 2 / 3 / 4** | shoulders |
| Quick save / quick load | **V / B** | save-state slot |

Select and Triangle are unbound. `V` writes the active save-state slot and `B` restores
it. Gamepads work automatically. Click the stage once if keyboard focus is lost. The
in-player menu (bottom bar / right-click) holds save states, remapping and audio options.
`?debug` in the URL turns on the core boot log in the browser console.

## LAN / online multiplayer

Every browser that opens the page appears in the **Network Players** list. Pressing
**Enter** boots the game and automatically makes the first player host (room max 4);
others pressing **Enter** join and receive the host state. Up to 4 clients stay in a
lockstep input/state stream (the original disc is 2-player co-op; extra slots join as
synchronized controllers). The same origin WebSocket endpoints are `/lobby`, `/netplay`
and `/list`.

On the same LAN, open the LAN URL printed by `msx start` / `msx status`. Across the
internet, point browsers at the VPS URL; allow TCP 8080 through the firewall/security
group. For TLS and port 80/443, put Caddy or Nginx in front and enable WebSocket
upgrade for `/lobby`, `/netplay`, `/list`; keep the `Cross-Origin-Opener-Policy` and
`Cross-Origin-Embedder-Policy` response headers intact.

## Server notes

- The runtime is a static site plus a single Node server. No `.img`/`.sub` copy is
  shipped: the 15.2 MB xz container is rebuilt on the first request for
  `rom/Metal Slug X.zip.dat` (a cached, uncompressed stored 7z archive of
  `Metal Slug X.img` + `.sub`). Expect roughly 250 MB server RSS after the first disc
  load; a 512 MB VPS is adequate.
- No internet access is needed at runtime. No npm dependencies.
- The VPS server only serves the site and relays WebSockets; emulation runs in each
  player's browser.
- Lockstep input lead is tuned for LAN (~4-5 frames). If WAN clients on a distant VPS
  see pause/stall stuttering, increase the lead constant in `ported/assets/lan.js`
  (packed as `assets/lan.js.br`; `node ported/pack.mjs unpack . assets/lan.js`).

## Development

Source layout:

```
bin/msx.mjs            CLI
lib/                   daemon + systemd helpers
ported/                the web port (assets, data, rom container, server, verify/)
install.sh             VPS installer
```

Run locally from a checkout:

```bash
node bin/msx.mjs serve 8080 --open
node bin/msx.mjs start --port 8080
node bin/msx.mjs status
node bin/msx.mjs stop
```

Verification harness: `cd ported/verify && npm ci && node verify.mjs && node lan.mjs`.
Runtime packing: `node ported/pack.mjs unpack .`, edit, then `node ported/pack.mjs pack .`.

## Licensing

The packaging/CLI/server code in this repository is MIT-licensed (see `LICENSE`).
Metal Slug X and its original game data are the property of SNK; the disc image data
included for the port is not covered by that license.
