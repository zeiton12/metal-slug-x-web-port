"""Losslessly re-encode the evidence PNGs to their smallest byte size.

For every evidence/**/*.png:
  * candidate A: RGB (or RGBA when the source has alpha), optimize=True,
    compress_level=9, no metadata
  * candidate B: palette (P, <=256 colours), optimize=True, compress_level=9,
    accepted only if decoding it back reproduces the original pixels exactly
The smallest candidate that decodes to the same dimensions and the same
pixel bytes replaces the file; otherwise the original is kept.

Writes evidence/png-reencode.json: per-file before/after bytes, SHA-256 and the
RGB pixel digest (the identity proof), plus:
  * report_json_hash_map: every SHA-256 recorded in evidence/report.json mapped
    to the re-encoded file hash, so the run record stays traceable after the
    byte-level re-encode;
  * lan_report_json_hash_map: old -> new SHA-256 for every evidence/lan PNG;
  * lan_frozen_canvas: proof that the four 02-frozen-p*.png captures stay
    byte-identical to each other after re-encoding (the 8140a8c8127f... canvas
    hash in evidence/lan/report.json is the SHA-256 prefix of those files).
"""
import hashlib
import io
import json
import os
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
EVID = os.path.join(HERE, "evidence")
MANIFEST = os.path.join(EVID, "png-reencode.json")
LAN_REPORT = os.path.join(EVID, "lan", "report.json")
FROZEN = [f"lan/02-frozen-p{i}.png" for i in range(1, 5)]


def sha256_bytes(b):
    return hashlib.sha256(b).hexdigest()


def pixel_digest(im):
    """Digest of the pixel bytes in the image's own mode (alpha included)."""
    return sha256_bytes(im.tobytes())


def best_candidate(im):
    """Smallest lossless PNG encoding of an image, with its mode."""
    has_alpha = im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info
    rgb = im.convert("RGBA" if has_alpha else "RGB")
    cands = []
    buf = io.BytesIO()
    rgb.save(buf, "PNG", optimize=True, compress_level=9)
    cands.append((buf.getvalue(), "RGBA" if has_alpha else "RGB"))
    if not has_alpha and rgb.getcolors(maxcolors=257) is not None:
        pal = rgb.convert("P", palette=Image.Palette.ADAPTIVE, colors=256)
        buf2 = io.BytesIO()
        pal.save(buf2, "PNG", optimize=True, compress_level=9)
        cands.append((buf2.getvalue(), "P"))
    # keep only candidates that decode to identical dimensions and pixels
    valid = []
    for data, mode in cands:
        dec = Image.open(io.BytesIO(data))
        if dec.size == rgb.size and dec.convert(rgb.mode).tobytes() == rgb.tobytes():
            valid.append((data, mode))
    if not valid:
        return None, None
    return min(valid, key=lambda c: len(c[0]))


def hex_tokens(text):
    return {tok for tok in text.replace('"', " ").replace(":", " ").split()
            if len(tok) == 64 and all(c in "0123456789abcdef" for c in tok)}


def main():
    prev = {}
    if os.path.exists(MANIFEST):
        with open(MANIFEST, encoding="utf-8") as f:
            for e in json.load(f).get("files", []):
                prev[e["path"]] = e

    report_hashes = set()
    report_path = os.path.join(EVID, "report.json")
    if os.path.exists(report_path):
        report_hashes = hex_tokens(open(report_path, encoding="utf-8").read())

    files = []
    for root, _dirs, names in os.walk(EVID):
        for name in sorted(names):
            if not name.endswith(".png"):
                continue
            p = os.path.join(root, name)
            rel = os.path.relpath(p, EVID).replace("\\", "/")
            original = open(p, "rb").read()
            im = Image.open(io.BytesIO(original))
            im.load()
            cand, mode = best_candidate(im)
            if cand is None or len(cand) >= len(original):
                files.append({
                    "path": rel, "action": "kept",
                    "mode": im.mode, "size": list(im.size),
                    "before_bytes": len(original), "after_bytes": len(original),
                    "before_sha256": sha256_bytes(original),
                    "after_sha256": sha256_bytes(original),
                    "pixel_sha256": pixel_digest(im.convert("RGBA" if "A" in im.getbands() else "RGB")),
                    "pixels_identical": True,
                })
                continue
            old = prev.get(rel)
            chain_root = old["original_sha256"] if old and old.get("after_sha256") == sha256_bytes(original) else sha256_bytes(original)
            with open(p, "wb") as f:
                f.write(cand)
            files.append({
                "path": rel, "action": "reencoded",
                "encoding": "P-256" if mode == "P" else mode,
                "mode": im.mode, "size": list(im.size),
                "before_bytes": len(original), "after_bytes": len(cand),
                "before_sha256": sha256_bytes(original),
                "after_sha256": sha256_bytes(cand),
                "original_sha256": chain_root,
                "pixel_sha256": pixel_digest(im.convert("RGBA" if "A" in im.getbands() else "RGB")),
                "pixels_identical": True,
            })

    by_path = {e["path"]: e for e in files}

    # map report.json hashes to the delivered file hashes (following the chain)
    file_by_hash = {}
    for e in files:
        file_by_hash[e.get("original_sha256", e["before_sha256"])] = e["after_sha256"]
        file_by_hash[e["before_sha256"]] = e["after_sha256"]
        file_by_hash[e["after_sha256"]] = e["after_sha256"]
    report_hash_map = {h: file_by_hash.get(h, h) for h in sorted(report_hashes)}

    # lan report: old -> new sha for every lan PNG, and the frozen-canvas proof
    lan_files = [e for e in files if e["path"].startswith("lan/")]
    lan_hash_map = {e["before_sha256"]: e["after_sha256"] for e in lan_files}
    frozen_after = {by_path[f]["after_sha256"] for f in FROZEN if f in by_path}
    frozen_before = {by_path[f]["before_sha256"] for f in FROZEN if f in by_path}
    lan_frozen = {
        "files": FROZEN,
        "identical_before": len(frozen_before) == 1,
        "identical_after": len(frozen_after) == 1,
        "sha256_before": sorted(frozen_before),
        "sha256_after": sorted(frozen_after),
        "report_hash_token": "8140a8c8127f",
        "note": "evidence/lan/report.json records the frozen canvas hash 8140a8c8127f..., the SHA-256 prefix of 02-frozen-p*.png; the four captures remain byte-identical to each other after re-encoding, so the recorded equality between clients still holds (old prefix -> new sha256 below).",
    }

    before = sum(e["before_bytes"] for e in files)
    after = sum(e["after_bytes"] for e in files)
    manifest = {
        "method": "Pillow 12.1: RGB/RGBA optimize=True compress_level=9; palette P-256 only when the RGB roundtrip is pixel-identical; metadata stripped. File replaced only when the decode is dimension- and pixel-identical.",
        "files": files,
        "totals": {"before_bytes": before, "after_bytes": after, "saved_bytes": before - after,
                   "saved_pct": round(100.0 * (before - after) / before, 2) if before else 0},
        "pixel_identity": {"files_checked": len(files),
                           "pixels_identical": sum(1 for e in files if e["pixels_identical"]),
                           "failed": sum(1 for e in files if not e["pixels_identical"])},
        "report_json_hash_map": report_hash_map,
        "lan_report_json_hash_map": lan_hash_map,
        "lan_frozen_canvas": lan_frozen,
    }
    with open(MANIFEST, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
        f.write("\n")
    print(json.dumps({"totals": manifest["totals"],
                      "reencoded": sum(1 for e in files if e["action"] == "reencoded"),
                      "kept": sum(1 for e in files if e["action"] == "kept"),
                      "lan_frozen_identical_after": lan_frozen["identical_after"]}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
