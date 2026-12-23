#!/usr/bin/env node
// Zero-dependency static server for the Metal Slug X web port.
// The implementation is brotli-packed in serve.impl.mjs.br; this bootstrap
// expands it in memory and imports it with the real site directory substituted,
// so no file is left unpacked on disk. Usage: node serve.mjs [port]
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const packed = path.join(ROOT, "serve.impl.mjs.br");
const src = (fs.existsSync(packed) ? zlib.brotliDecompressSync(fs.readFileSync(packed)) : fs.readFileSync(path.join(ROOT, "serve.impl.mjs")))
  .toString("utf8")
  .replace(/__MSX_ROOT__/g, () => JSON.stringify(ROOT));
await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));
