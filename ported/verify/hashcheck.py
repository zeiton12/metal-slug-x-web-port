"""Lossless-source checks for the Metal Slug X web port.

Verifies that `rom/Metal Slug X.disc.xz` (the xz-compressed MSXCD1 sector-aware
container served by serve.mjs) reconstructs the supplied CloneCD dump in
../original/ byte-for-byte, and that the small `rom/Metal Slug X.ccd` copy is
identical. Decoding is done by the port's own tools/disc-codec.mjs (xz ->
MSXCD1 -> .img/.sub), so this also proves the exact code path used at runtime.
"""
import hashlib
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = os.path.dirname(HERE)
ROOT = os.path.dirname(PORT)
ORIGINAL = os.path.join(ROOT, "original")
ROM = os.path.join(PORT, "rom")
DISC_XZ = os.path.join(ROM, "Metal Slug X.disc.xz")
CODEC = os.path.join(PORT, "tools", "disc-cli.mjs")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main():
    out = {"ok": True, "original": {}, "reconstructed": {}, "ccd_copy": {}, "disc_container": {}}

    for name in ["Metal Slug X.img", "Metal Slug X.sub", "Metal Slug X.ccd"]:
        p = os.path.join(ORIGINAL, name)
        out["original"][name] = {"size": os.path.getsize(p), "sha256": sha256_file(p)}

    # ccd travels uncompressed next to the container
    ccd_rom = os.path.join(ROM, "Metal Slug X.ccd")
    ccd = {"size": os.path.getsize(ccd_rom), "sha256": sha256_file(ccd_rom)}
    ccd["identical"] = ccd["sha256"] == out["original"]["Metal Slug X.ccd"]["sha256"]
    out["ccd_copy"] = ccd
    if not ccd["identical"]:
        out["ok"] = False

    # The compressed container: size, hash, then decode with the shipped codec.
    out["disc_container"] = {
        "path": "rom/Metal Slug X.disc.xz",
        "size": os.path.getsize(DISC_XZ),
        "sha256": sha256_file(DISC_XZ),
    }
    proc = subprocess.run(
        ["node", CODEC, "--hash", DISC_XZ],
        capture_output=True,
        text=True,
        timeout=300,
    )
    if proc.returncode != 0:
        out["ok"] = False
        out["decode_error"] = (proc.stderr or proc.stdout or "").strip()[:2000]
        print(json.dumps(out, indent=2))
        return 1
    dec = json.loads(proc.stdout.strip().splitlines()[-1])
    out["disc_container"]["decode_ms"] = dec.get("ms")
    for key, name in [("img", "Metal Slug X.img"), ("sub", "Metal Slug X.sub")]:
        o = out["original"][name]
        r = {
            "size": dec[key + "_bytes"],
            "sha256": dec[key + "_sha256"],
        }
        r["identical"] = r["size"] == o["size"] and r["sha256"] == o["sha256"]
        out["reconstructed"][name] = r
        if not r["identical"]:
            out["ok"] = False
    out["sectors"] = dec.get("sectors")
    total_raw = out["original"]["Metal Slug X.img"]["size"] + out["original"]["Metal Slug X.sub"]["size"]
    out["raw_bytes_img_sub"] = total_raw
    out["container_bytes"] = out["disc_container"]["size"]
    out["ratio"] = round(out["container_bytes"] / total_raw, 5)

    print(json.dumps(out, indent=2))
    return 0 if out["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
