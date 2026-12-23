"""MSXCD1: lossless CD-image transform codec (Metal Slug X / Mode 2 Form 1 2352-byte sectors).

Container: magic, header, per-sector class map, then streamed payloads:
  class 0 = Mode 2 Form 1 conforming: bytes 0..2071 kept, EDC+ECC P/Q regenerated
  class 1 = Mode 2 Form 2 conforming: bytes 0..2347 kept, EDC regenerated
  class 2 = raw 2352-byte sector
  subchannel: 94-byte records (Q CRC dropped) transposed, or 96-byte transposed fallback.

usage:
  python codec.py encode <img> <sub> <container>
  python codec.py decode <container> <img> <sub>
"""
import numpy as np, struct, sys

SEC = 2352
SYNC = np.array([0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0], np.uint8)
MAGIC = b"MSXCD1\0\0"

# GF(2^8) tables (ecm.c convention) and CD-ROM EDC CRC32 table (reflected 0xD8018001)
F = np.zeros(256, np.uint8); B = np.zeros(256, np.uint8)
for i in range(256):
    j = ((i << 1) ^ (0x11D if i & 0x80 else 0)) & 0xFF
    F[i] = j; B[i ^ j] = i
EDC = np.zeros(256, np.uint32)
for i in range(256):
    e = i
    for _ in range(8):
        e = (e >> 1) ^ (0xD8018001 if e & 1 else 0)
    EDC[i] = e
CRC16 = np.zeros(256, np.uint16)
for i in range(256):
    c = i << 8
    for _ in range(8):
        c = ((c << 1) ^ 0x1021) & 0xFFFF if c & 0x8000 else (c << 1) & 0xFFFF
    CRC16[i] = c

def edc_calc(mat):
    e = np.zeros(mat.shape[0], np.uint32)
    for i in range(mat.shape[1]):
        e = (e >> 8) ^ EDC[(e ^ mat[:, i].astype(np.uint32)) & 0xFF]
    return e

def ecc_block(src, major_count, minor_count, major_mult, minor_inc):
    n, size = src.shape
    dest = np.zeros((n, major_count * 2), np.uint8)
    for major in range(major_count):
        index = (major >> 1) * major_mult + (major & 1)
        a = np.zeros(n, np.uint8); b = np.zeros(n, np.uint8)
        for _ in range(minor_count):
            t = src[:, index]
            index += minor_inc
            if index >= size: index -= size
            a ^= t; b ^= t
            a = F[a]
        a = B[F[a] ^ b]
        dest[:, major] = a
        dest[:, major + major_count] = a ^ b
    return dest

def ecc_fix(img, idx):
    """Regenerate EDC + ECC P/Q for the given Mode 2 Form 1 sectors, in place."""
    d = img[idx]
    e = edc_calc(d[:, 16:2072])
    for k in range(4):
        img[idx, 2072 + k] = (e >> (8 * k)) & 0xFF
    src = img[idx].copy(); src[:, 12:16] = 0
    src[:, 2076:2248] = ecc_block(src[:, 12:2076], 86, 24, 2, 86)
    img[idx, 2076:2248] = src[:, 2076:2248]
    img[idx, 2248:2352] = ecc_block(src[:, 12:2248], 52, 43, 86, 88)

def qcrc(sub_q):
    crc = np.zeros(len(sub_q), np.uint16)
    for i in range(10):
        crc = ((crc << 8) & 0xFFFF) ^ CRC16[((crc >> 8) ^ sub_q[:, i]) & 0xFF]
    return crc ^ 0xFFFF

def encode(img, sub):
    n = len(img)
    mode = img[:, 15]; submode = img[:, 18]
    form2 = (mode == 2) & ((submode & 0x20) != 0)
    f1 = np.where((mode == 2) & ~form2)[0]
    f2 = np.where(form2)[0]
    cls = np.zeros(n, np.uint8)
    cls[f2] = 1
    # demote nonconforming Form 1 sectors to raw
    for idx in (f1,):
        d = img[idx]
        e = edc_calc(d[:, 16:2072])
        stored = d[:, 2072].astype(np.uint32) | (d[:, 2073].astype(np.uint32) << 8) | \
                 (d[:, 2074].astype(np.uint32) << 16) | (d[:, 2075].astype(np.uint32) << 24)
        src = d.copy(); src[:, 12:16] = 0
        p = ecc_block(src[:, 12:2076], 86, 24, 2, 86)
        q = ecc_block(src[:, 12:2248], 52, 43, 86, 88)
        ok = (e == stored) & (p == d[:, 2076:2248]).all(1) & (q == d[:, 2248:2352]).all(1)
        bad = idx[~ok]
        cls[bad] = 2
        f1 = idx[ok]
    if len(f2):
        d = img[f2]
        e = edc_calc(d[:, 16:2348])
        stored = d[:, 2348].astype(np.uint32) | (d[:, 2349].astype(np.uint32) << 8) | \
                 (d[:, 2350].astype(np.uint32) << 16) | (d[:, 2351].astype(np.uint32) << 24)
        bad = f2[(e != stored)]
        cls[bad] = 2
        f2 = f2[e == stored]
    raw = np.where(cls == 2)[0]
    # subchannel
    q = sub[:, 12:24]
    if (qcrc(q) == ((q[:, 10].astype(np.uint16) << 8) | q[:, 11])).all():
        sub_mode = 1
        rec = np.concatenate([sub[:, 0:22], sub[:, 24:96]], axis=1)
    else:
        sub_mode = 0
        rec = sub
    hdr = MAGIC + struct.pack("<IIIIB", n, len(f1), len(f2), len(raw), sub_mode) + b"\0" * 7
    return b"".join([hdr, cls.tobytes(), img[f1, 0:2072].tobytes(), img[f2, 0:2348].tobytes(),
                    img[raw].tobytes(), rec.T.copy().tobytes()]), (len(f1), len(f2), len(raw), sub_mode)

def decode(buf):
    assert buf[:8] == MAGIC
    n, n1, n2, nr, sub_mode = struct.unpack("<IIIIB", buf[8:25])
    pos = 32
    cls = np.frombuffer(buf, np.uint8, count=n, offset=pos); pos += n
    img = np.zeros((n, SEC), np.uint8)
    f1 = np.where(cls == 0)[0]; f2 = np.where(cls == 1)[0]; raw = np.where(cls == 2)[0]
    assert (len(f1), len(f2), len(raw)) == (n1, n2, nr)
    img[f1, 0:2072] = np.frombuffer(buf, np.uint8, count=n1 * 2072, offset=pos).reshape(-1, 2072); pos += n1 * 2072
    img[f2, 0:2348] = np.frombuffer(buf, np.uint8, count=n2 * 2348, offset=pos).reshape(-1, 2348); pos += n2 * 2348
    img[raw] = np.frombuffer(buf, np.uint8, count=nr * SEC, offset=pos).reshape(-1, SEC); pos += nr * SEC
    k = 94 if sub_mode else 96
    rec = np.frombuffer(buf, np.uint8, count=k * n, offset=pos).reshape(k, n).T.copy(); pos += k * n
    assert pos == len(buf), (pos, len(buf))
    sub = np.zeros((n, 96), np.uint8)
    if sub_mode:
        sub[:, 0:22] = rec[:, 0:22]
        sub[:, 24:96] = rec[:, 22:94]
        c = qcrc(sub[:, 12:24])
        sub[:, 22] = (c >> 8).astype(np.uint8)
        sub[:, 23] = (c & 0xFF).astype(np.uint8)
    else:
        sub[:] = rec
    ecc_fix(img, f1)
    if len(f2):
        e = edc_calc(img[f2, 16:2348])
        for kk in range(4):
            img[f2, 2348 + kk] = (e >> (8 * kk)) & 0xFF
    return img, sub

if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "encode":
        img = np.fromfile(sys.argv[2], np.uint8).reshape(-1, SEC)
        sub = np.fromfile(sys.argv[3], np.uint8).reshape(-1, 96)
        assert len(img) == len(sub)
        buf, info = encode(img, sub)
        open(sys.argv[4], "wb").write(buf)
        print(f"encoded {len(img)} sectors -> {len(buf)} bytes (f1={info[0]} f2={info[1]} raw={info[2]} sub_mode={info[3]})")
    elif cmd == "decode":
        buf = open(sys.argv[2], "rb").read()
        img, sub = decode(buf)
        img.tofile(sys.argv[3]); sub.tofile(sys.argv[4])
        print(f"decoded {len(img)} sectors -> {sys.argv[3]}, {sys.argv[4]}")
    else:
        sys.exit("usage: codec.py encode <img> <sub> <container> | decode <container> <img> <sub>")
