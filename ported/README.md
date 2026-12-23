# METAL SLUG X — Web Port

Metal Slug X (PlayStation, 1999, NTSC-U, serial **SLUS-012.12**) running in the browser from the
unmodified original disc image. Native 320×240 output, integer-scaled with nearest-neighbour
sampling; original sprites, timing, audio and memory-card behaviour preserved by running the
original executables on an emulated PlayStation.

```
cd ported
node serve.mjs            # http://127.0.0.1:8080/
```

On Windows, double-click **`run.bat`** instead (Node.js required): it runs `serve.mjs`,
picks the next free port when 8080 is busy, and opens the default browser.

Open `http://127.0.0.1:8080/` and press **PRESS START**. `serve.mjs` listens on all interfaces
(`0.0.0.0`) and prints the LAN addresses on startup (`LAN (Ethernet): http://192.168.x.x:8080/`);
anyone on the same network opens that address to join the player list and play (allow Node through
the Windows firewall on private networks if prompted). `serve.mjs` is required for playback: it
rebuilds the disc archive, decodes the brotli-packed assets and runs the LAN lobby/netplay relay on
the fly (`node serve.mjs [port]`, zero npm dependencies, Node 18+). No internet access is needed at
runtime. The first disc load takes ~3–5 s while the server rebuilds the disc in memory; after that
it is cached for the life of the process.

## LAN multiplayer

- **Everyone connected appears in the player list.** Every page that opens the port (localhost or
  any LAN client) connects to the lobby WebSocket at `/lobby` and shows the **Network Players** panel
  with each connected client (`Player 1`, `Player 2`, …, its IP and status) before anyone presses a
  button.
- **Press START to join; the game connects itself.** Press `Enter` or click **PRESS START**: that
  boots the emulator and automatically claims or joins the session. The first player to press START
  becomes **host / P1** and opens the room as soon as its emulator is ready; everyone else who
  presses START joins automatically as guests (no room list, no IP entry, no manual Netplay menu).
  Guests receive the host's saved state and all clients run one lockstep input/state stream.
- **Room size: up to 4 players.** The room allows 4 members (slots 0–3). A 5th connected client
  still appears in the player list marked `WAITING — ROOM FULL`. The original Metal Slug X is a
  **2-player co-op** game (as the unmodified disc supports): slots 1–2 control P1 and P2 in-game;
  slots 3–4 join the room and stay in sync as extra/spectator controllers that the game's two
  player slots don't read. Swapping which two people take P1/P2 is done by leaving/re-pressing START.
- **Host leaving / re-host.** If the host's page closes, the room is dissolved, guests reset to
  waiting, and pressing START on any remaining page makes that player the new host so others can
  join again.
- **How the sync works.** Host snapshots the emulator state (`getState()`, ~4.4 MB) and sends it to
  the room; guests `loadState()` and reply ready; the host broadcasts GO. Every client then samples
  its 24 local buttons, sends input snapshots 4 frames ahead and applies the identical per-frame
  button bundle for all slots through the core's per-frame `postMainLoop` hook. If a frame's input is
  late the client pauses its emulator synchronously (EmulatorJS pause/play gate; extra paused hook
  ticks are ignored) and resumes when the bundle arrives, so no frame runs without its inputs. A
  lockstep heartbeat every 120 frames exchanges the applied-input hash chain and applied count; any
  mismatch triggers a fresh host state sync. Membership changes (join/leave) always start a new
  epoch with a fresh state snapshot.

## Controls

| Action | Key | PlayStation button |
| --- | --- | --- |
| Move / aim up / crouch | **W A S D** | D-pad |
| Shoot | **Z** | □ (Square) |
| Jump / confirm | **Space** | ✕ (Cross) |
| Grenade | **Q** | ○ (Circle) |
| Start | **Enter** | START |
| L1 / R1 / L2 / R2 | **1 / 2 / 3 / 4** | shoulders |
| Quick save / quick load | **V / B** | save state slot |

Select and Triangle are not bound (this disc has no melee action). **V** writes the active
save-state slot and **B** restores it; the in-player menu shows the slot and has the same
save/load actions. Stored browser controls from older builds are discarded once on load
(`msx-controls-version` in localStorage), so the shipped mapping always applies after an update.

The PlayStation glyphs are the buttons as this disc build reads them: pressing ✕ jumps, □ fires,
○ throws a grenade (verified by frame capture on the emulated console). In-game menus confirm with
✕ as well — **Enter** starts from the title screen, then **Space** selects
`ARCADE MISSION → OK? YES → Soldier Select → Marco` and drops you into Mission 1.

Gamepads work automatically. The in-player menu (bottom bar, or right-click) has save states,
control remapping, audio volume, core options and fullscreen. Click the stage if keyboard focus
is ever lost. `?debug` on the URL turns on the core's boot log in the browser console.

## What is on disk

The port is a static site plus one zero-dependency Node server. Total on-disk size is
**19,080,403 B (18.2 MiB)** — down from 208.3 MB incl. `node_modules` (‑90.8 %) / 194.1 MB without
(‑90.2 %). No `.img`, `.sub` or archive copy of the disc is stored: they are rebuilt byte-identically
on demand.

```
ported/
  index.html.br                 shell page (brotli-packed; served as index.html)
  assets/
    shell.css.br, shell.js.br   layout / integer-scaling stage / fullscreen / mute
    lan.js.br, lan.css.br       LAN lobby UI + lockstep netplay engine (minified)
    fonts/fonts.css.br + BarlowCondensed-600.woff2, BarlowCondensed-800i.woff2,
          JetBrainsMono-400.woff2        (subset to used glyphs; 51 KB total)
  data/                         pruned EmulatorJS 4.2.3 runtime (8 files)
    emulator.min.js.br          426 KB -> 97 KB brotli (netplay client patched to window.__msxIo)
    emulator.min.css.br, loader.js.br (minified), version.json.br,
    localization/en-US.json.br (compact), cores/reports/pcsx_rearmed.json.br
    cores/pcsx_rearmed-wasm.data       1,025,261 B repacked 7z core (libretro js+wasm, postMainLoop hook patch)
    compression/extract7z.js.br        extracts the 7z core package and the stored-7z disc archive
  rom/
    Metal Slug X.disc.xz        15,205,244 B — xz(LZMA2 lc=4 pb=3 depth=4000 check=none) of the 96,116,254 B MSXCD1 container
    Metal Slug X.ccd            771 B original CloneCD descriptor
  serve.mjs                     854 B bootstrap: expands serve.impl.mjs.br and imports it with the site root
  serve.impl.mjs.br             2,889 B packed server implementation (disc route -> stored 7z, .br assets, LAN bind, net attach)
  tools/
    br-loader.mjs               loads brotli-packed tool modules at runtime (minified)
    disc-cli.mjs                CLI: decode container -> .img/.sub or print --hash JSON (minified)
    disc-codec.mjs.br           MSXCD1 decoder (EDC/ECC P/Q + Q-channel CRC regeneration)
    xz-decompress.min.js.br     vendored xz decoder (MIT; xz-embedded wasm, 20 KB -> 8.4 KB)
    msxcd1_encode.py            lossless encoder for the container format (Python 3 + numpy)
    net-server.mjs.br           LAN lobby + netplay relay bundle (ws-server + net-server, minified)
  pack.mjs                      brotli pack/unpack maintenance tool (`unpack` restores plain files)
  run.bat                       Windows launcher: pick free port, start server, open browser
  verify/                       verification harness + evidence (verify.mjs, lan.mjs, states, evidence)
  README.md
```

`rom/Metal Slug X.ccd` and the container are the only disc data kept in the port. The original
CloneCD dump (`.ccd` / `.img` / `.sub`) stays untouched in `../original/`.

### Lossless compression pipeline

1. **Disc image → MSXCD1 sector-aware container.** `Metal Slug X.img` is 44,354 sectors × 2352 B
   (Mode 2/2352): 44,350 Mode 2 Form 1 sectors whose EDC, ECC P and ECC Q all conform to the
   standard algorithm, plus 4 Mode 2 Form 2 sectors with conforming EDC. `.sub` is 44,354 × 96 B;
   the Q-channel CRC16 is valid on every sector. The container keeps only the non-redundant bytes:
   Form 1 → bytes 0..2071 (2072 B) with EDC + ECC P/Q regenerated; Form 2 → bytes 0..2347 with EDC
   regenerated; any nonconforming sector would be stored raw (none needed); subchannel stored
   transposed with the Q CRC regenerated (94 B records). Header: `MSXCD1\0\0`, `u32 n, n_f1, n_f2,
   n_raw`, `u8 sub_mode`, 7 reserved bytes, class map. This removes 12.5 MB of pure redundancy:
   108,578,592 B → **96,116,254 B**, and makes the stream far more compressible.
2. **xz.** `xz --lzma2=preset=9e,lc=4,pb=3,depth=4000 --check=none -T1 -c container` →
   **15,205,244 B** (14.0 % of the raw `.img` + `.sub`; 5.7× smaller than the original 74.9 MB
   deflate zip). The `.xz` stream uses no checksum (`--check=none`) and a 64 MiB dictionary, which
   the vendored xz-embedded decoder handles.
3. **Runtime rebuild in `serve.mjs`.** On the first request for `rom/Metal Slug X.zip.dat` the
   server runs xz-decompress (wasm, ~1.7 s) → MSXCD1 decode in JS (~0.6–0.8 s, regenerates all
   EDC/ECC + Q CRC) → builds a stored (uncompressed) **7z archive** (Copy coder, one folder per
   file, CRC32 per file) of `Metal Slug X.img` + `Metal Slug X.sub` (108,578,747 B, ~50 ms) and
   caches it in memory. The browser receives that 7z at the unchanged URL; EmulatorJS detects 7z
   by magic bytes and uses its 7z extractor — already needed to unpack the core `.data` — so
   `extractzip.js` is not shipped at all. The worker extracts the byte-exact `.img` + `.sub`, and
   the core logs `Loaded CD Image: /Metal Slug X.img[+sub] (104320608 bytes)`. Range and HEAD
   requests are served from the same buffer.
4. **Runtime pruning.** `data/` went from 45 files / 6,513,208 B to 9 files / 1,985,614 B; after
   the core repack, brotli packing, compact JSON and removing `extractzip.js.br` (stored-7z disc
   route above) the runtime is **8 files / 1,191,530 B**. Removed: the unused `mednafen_psx_hw`
   cores and `pcsx_rearmed-legacy` core (3,450,024 B), unminified `data/src/` (584,541 B), 20
   unused locales + `retroarch.json` (215,989 B), `libunrar.*` (240,483 B), `emulator.css`
   (33,532 B), `extractzip.js` (packed 48,695 B), READMEs/reports. `loader.js` is patched so
   `?debug` still loads the minified bundle (the unminified `src/` fallback is not shipped) while
   core boot logs remain echoed in the console, and minified to 1,469 B packed.
5. **Core repack.** `cores/pcsx_rearmed-wasm.data` re-archived with 7z LZMA1
   (`d=4m:fb=273:lc=4:pb=0`, solid): 1,039,627 → **1,025,261 B** with the same five members
   (`pcsx_rearmed_libretro.js/.wasm`, `build.json`, `core.json`, `license.txt`). The core's Emscripten
   `MainLoop.runIter` carries a 49-byte hook so `Module.postMainLoop`, assigned later by EmulatorJS /
   the LAN netplay kit, is invoked after every emulated frame (EmulatorJS 4.2.3's stock netplay hook
   never fired because the core snapshotted `Module.postMainLoop` once at startup).
6. **Brotli-packed text assets.** 13 text assets (index.html, shell + LAN css/js, fonts.css,
   EmulatorJS js/css/json, compact en-US/version/core-report JSON, `extract7z.js`) total
   **176,915 B** packed. `serve.mjs` transparently serves `<path>.br` as `<path>` with the original
   MIME type, length, Range/HEAD support, caching decoded buffers by path+mtime+size.
   `node pack.mjs unpack .` restores plain text files at any time (repack explicit server modules
   with `node pack.mjs pack . serve.impl.mjs tools/net-server.mjs`; assets are auto-discovered).
7. **Shell and fonts.** HTML/CSS/JS minified; WOFF2 subset to the glyphs actually rendered; the
   unused Barlow Condensed 800 weight dropped; `JetBrainsMono-700.woff2` was byte-identical to
   `-400.woff2` and is deduped in `fonts.css`. 157,110 → **70,195 B**; landing pages at 1920×1080
   and 1440×1200 render pixel-identically.
8. **Verification footprint.** `verify/node_modules` (14.1 MB) is not shipped (`npm ci` restores
   `playwright-core`); the menu save state is stored as xz (724,164 B); all 36 evidence PNGs are
   losslessly re-encoded (35 changed, ‑18.65 %; palette only when the RGB roundtrip is
   pixel-identical, each file proven same dimensions + same pixel bytes in `png-reencode.json`).
9. **Server/tool code packing.** `serve.mjs` is an 854 B bootstrap that expands
   `serve.impl.mjs.br` (2,889 B) and imports it with the real site root; the LAN relay modules are
   bundled into `tools/net-server.mjs.br` (4,020 B); `lan.js` is terser-minified + brotli-packed
   (4,916 B); `br-loader.mjs` (623 B) and `disc-cli.mjs` (1,013 B) are minified. Combined server +
   tool + LAN client code went from 49,425 B to 14,223 B.

### Size before / after

| Component | Before (bytes) | After (bytes) |
| --- | ---: | ---: |
| `rom/` | 183,517,548 | 15,206,015 |
| `data/` | 6,513,208 | 1,191,530 |
| `assets/` | 148,228 | 60,128 |
| root + `tools/` (`serve.mjs` + `serve.impl.mjs.br`, `pack.mjs`, `run.bat`, README, minified tools & bundled net server) | 21,470 | 55,156 |
| `verify/` excl. `node_modules` (scripts, `lan.mjs`, states, optimized evidence incl. `evidence/lan/`, logs) | 3,927,633 | 2,567,574 |
| `verify/node_modules` | 14,147,995 | 0 (`npm ci` restores it) |
| **Total** | **208,276,082** | **19,080,403** |

## Verification

```
cd ported/verify
npm ci                     # playwright-core (uses an installed Chromium/Chrome; CHROME_PATH overrides)
node verify.mjs            # single-player/pixel/port verification, VERIFY_PORT=8095 by default
node lan.mjs               # LAN multiplayer: 4 browser clients + 5th client via LAN IP, VERIFY_LAN_PORT=8097
python optimize-evidence.py   # optional: losslessly re-slims regenerated PNGs after a run
```

Last runs: **ALL CHECKS PASS** (`verify/verify-run.log`, `verify/evidence/report.json`) and
**LAN ALL PASS** (`verify/lan-run.log`, `verify/evidence/lan/report.json`).

LAN checks (`verify/lan.mjs`, evidence in `verify/evidence/lan/`):

| Check | Result |
| --- | --- |
| Player list presence | 4 independent browser pages all see `Player 1–4` (with IPs) before anyone presses Start; a 5th page opened via the machine's LAN IP (`http://<lan-ip>:<port>/`) appears in every list |
| Start-to-join, auto host | P1 clicking PRESS START boots and auto-opens the room as host; P2/P3/P4 each pressing Enter boots and auto-joins; all 4 end in one lockstep epoch with slots `[0,1,2,3]`, room `4/4` |
| 4-player lockstep | Applied-input hash chain + applied count heartbeat matches on all 4 clients (epoch 4, frame 120); after host `D` + P2 `Enter`, `A`, `Z` inputs all 4 stay active |
| Frozen-frame equality | All 4 freeze at the exact same logical frame, identical `applyCount` and `applyHash`, and the four canvas PNGs are **byte-identical** (run log records the capture hash, e.g. `8140a8c8127f…`; `png-reencode.json` maps it to the delivered re-encoded file while proving pixel identity) |
| Room full | Room stays `4/4`; 5th client shows `WAITING — ROOM FULL` (does not join) |
| Host leave / re-host | Host page closes → room dissolves, remaining guests reset to waiting; P2 pressing Enter becomes new host, P3 pressing Enter auto-joins the new room and lockstep restarts; zero page/console errors |

| Check | Result |
| --- | --- |
| Source integrity / lossless reconstruction | `rom/Metal Slug X.disc.xz` decoded by the shipped `tools/disc-cli.mjs` reproduces the original `.img` (SHA-256 `8c918030…060cad`) and `.sub` (`1469f4c8…ee472b`) byte-for-byte; `.ccd` copy matches; container is 15,205,244 B |
| Boot log (core) | `Loaded CD Image: /Metal Slug X.img[+sub] (104320608 bytes)`, `CD-ROM ID: SLUS01212`, `manual booting 'SLUS_012.12;1'`, `Geometry: 256x240 … FPS: 60.00, Sample rate: 44100.00 Hz` |
| Geometry | 1920×1080 viewport → stage 960×720, `scale=3`, canvas backing store 960×720; 2× stage check → backing 640×480 |
| Pixel fidelity, main menu (static) | Native 320×240 frame vs displayed canvas: **100 %** of 3×3 (and 2×2) blocks flat; 89.1 % of pixels equal the native PNG exactly, the rest differ by at most **1 LSB** per channel (RGB565→RGB888 rounding in the GL output path); max Δ = 1 |
| Pixel fidelity, gameplay | 100 % of 3×3 blocks flat → canvas is a pure nearest-neighbour 3× upscale of a 320×240 frame |
| Input & play | Title → Main Menu → `OK? YES` → Soldier Select (Marco) → Mission 1; frames captured while holding D / Z / Space / A / Q; every capture differs from the landed frame |
| Reproducibility | Fresh browser context (new storage, full re-boot of the disc) restored `states/menu.state.xz`; its 960×720 canvas capture is **byte-identical** (same SHA-256 PNG) to session 1 |

Evidence lives in `verify/evidence/`: `report.json`, `hashes.json`, `boot-console.log`,
`screens/` (landing, main menu, soldier select, Mission 1 start, full 1920×1080 gameplay page
`05-gameplay-full-page.png`, contact sheet `06-play-sequence.png`), `frames/` (native 320×240 PNGs
from the core, 3×/2× canvas captures, gameplay input sequence `gameplay-01-landed.png` …
`gameplay-09-grenade.png`), `compare-*.json`, `png-reencode.json` (lossless PNG proof for all evidence incl. LAN captures).

LAN evidence lives in `verify/evidence/lan/`: `report.json` (all checks + server log), landing page
with 4 players listed (`01-lobby-4-players.png`), the four byte-identical frozen canvases
(`02-frozen-p1.png` … `02-frozen-p4.png`), full pages of all 4 clients (`03-page-p1.png` …
`03-page-p4.png`), and the 5th LAN client shown `WAITING — ROOM FULL`
(`04-lobby-5th-room-full.png`, `05-p5-room-full.png`). Logs: `verify/verify-run.log`,
`verify/lan-run.log`.

### Notes

- **HLE BIOS**: no Sony BIOS image is shipped. The PCSX-ReARMed core uses its built-in HLE BIOS;
  the game boots, plays and saves. A real BIOS is optional and not needed for this port.
- **Boot message**: `NO METAL SLUG X DATA DETECTED. DATA LOAD CANCELLED.` flashes briefly during
  boot when there is no memory-card save to auto-load. This is the game's normal message.
- **Integer scaling**: the stage always takes the largest whole multiple of 320×240 (1×–5×) that
  fits the layout — 3× (960×720) at 1920×1080 and 1440×1200, 2× (640×480) when the window is
  smaller; below 640 px width it falls back to a fluid 4:3 fit. Fullscreen keeps integer scaling.
- **Frame timing**: the verification browser runs Chromium headless with SwiftShader at a steady
  60 fps; a GPU-backed browser has ample headroom. Core options pinned via `EJS_defaultOptions`:
  frame-skip `disabled`, GPU `dithering` `enabled`, SPU interpolation `gaussian`.
- **Testing scope**: the input flow was exercised through Mission 1 (movement, shooting, enemy
  hits/score, jumping, grenade). It does not claim a full game completion run.
- **Disc archive format**: the stored archive served at `rom/Metal Slug X.zip.dat` is a real 7z
  (Copy coder, uncompressed payload). The URL keeps its old name; EmulatorJS picks the 7z
  extractor from the magic bytes, so `extractzip.js` is not needed.
- **Server layout**: `serve.mjs` requires `serve.impl.mjs.br` next to it (or a plain
  `serve.impl.mjs` fallback); `tools/net-server.mjs.br` holds the bundled WebSocket/lobby/netplay
  relay. `node pack.mjs unpack .` restores plain text assets; for server modules use
  `node pack.mjs unpack . serve.impl.mjs tools/net-server.mjs`.
- **Multiplayer scope**: the original disc is 2-player co-op, so at most 2 people control characters
  simultaneously; the LAN lobby/room layer supports up to 4 connected members (slots 0–3 map to
  controller ports 1–4; the game reads ports 1–2). True 4-character simultaneous play is not
  supported by the unmodified game or by PSX multitap (Metal Slug X is not multitap-aware).
- **LAN access**: `serve.mjs` binds `0.0.0.0` by default and prints LAN URLs; override with
  `HOST=127.0.0.1` to restrict to localhost. Allow Node through the OS firewall on private networks.
  The lobby/netplay WebSockets use the same origin/port (`/lobby`, `/netplay`, `/list`).
- **Re-packing**: `tools/msxcd1_encode.py` regenerates the `MSXCD1` container from the original
  `.img` + `.sub` (`python tools/msxcd1_encode.py encode <img> <sub> <container>`), then
  `xz --lzma2=preset=9e,lc=4 -T1 -c container > "rom/Metal Slug X.disc.xz"`.
