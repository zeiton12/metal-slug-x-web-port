"""Compare a displayed canvas capture against the emulation core's native frame.

Usage: compare.py native.png canvas.png SCALE [result.json]

Checks
  1. canvas size == native size * SCALE
  2. every SCALE x SCALE block on the canvas is a single flat colour
     (i.e. the displayed frame is a pure nearest-neighbour block replication)
  3. compares each block against the native pixel: reports exact matches and
     the maximum channel delta (RGB565<->RGB888 rounding can be +/-1 LSB).
"""
import json
import sys
from PIL import Image

def main():
    native_path, canvas_path, scale = sys.argv[1], sys.argv[2], int(sys.argv[3])
    out_path = sys.argv[4] if len(sys.argv) > 4 else None

    n = Image.open(native_path).convert("RGB")
    c = Image.open(canvas_path).convert("RGB")
    nw, nh = n.size
    cw, ch = c.size
    res = {
        "native": {"path": native_path, "size": [nw, nh]},
        "canvas": {"path": canvas_path, "size": [cw, ch]},
        "scale": scale,
        "size_ok": (cw == nw * scale and ch == nh * scale),
        "blocks_total": nw * nh,
        "blocks_uniform": 0,
        "blocks_exact": 0,
        "blocks_within_1lsb": 0,
        "max_channel_delta": 0,
        "diff_pixels": 0,
        "canvas_pixels_total": cw * ch,
    }
    if not res["size_ok"]:
        print(json.dumps(res, indent=2))
        return 1

    cp = c.load()
    np_ = n.load()
    diff_px = 0
    for y in range(nh):
        for x in range(nw):
            first = cp[x * scale, y * scale]
            uniform = True
            for dy in range(scale):
                for dx in range(scale):
                    if cp[x * scale + dx, y * scale + dy] != first:
                        uniform = False
                        diff_px += 1
            if uniform:
                res["blocks_uniform"] += 1
            native_px = np_[x, y]
            if native_px == first:
                res["blocks_exact"] += 1
            else:
                if uniform:
                    diff_px += 1
            d = max(abs(native_px[i] - first[i]) for i in range(3))
            if d > res["max_channel_delta"]:
                res["max_channel_delta"] = d
            if d <= 1:
                res["blocks_within_1lsb"] += 1
    res["diff_pixels"] = diff_px
    res["blocks_uniform_pct"] = round(100.0 * res["blocks_uniform"] / res["blocks_total"], 4)
    res["blocks_exact_pct"] = round(100.0 * res["blocks_exact"] / res["blocks_total"], 4)
    res["blocks_within_1lsb_pct"] = round(100.0 * res["blocks_within_1lsb"] / res["blocks_total"], 4)
    res["pixel_exact"] = res["blocks_uniform"] == res["blocks_total"] and res["blocks_exact"] == res["blocks_total"]
    res["pixel_perfect_upscale"] = res["blocks_uniform"] == res["blocks_total"] and res["blocks_within_1lsb"] == res["blocks_total"]
    text = json.dumps(res, indent=2)
    if out_path:
        with open(out_path, "w", encoding="utf-8") as f:
            f.write(text + "\n")
    print(text)
    return 0 if res["pixel_perfect_upscale"] else 1


if __name__ == "__main__":
    sys.exit(main())
