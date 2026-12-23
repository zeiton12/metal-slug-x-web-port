#!/usr/bin/env node
// Zero-dependency asset packer for the Metal Slug X web port.
// Compresses text assets in place with brotli (<file>.br) and removes the original.
// The matching serve.mjs transparently decodes them, so URLs never change.
//
// Usage:
//   node pack.mjs [pack] [root] [files...]     pack (default mode)
//   node pack.mjs unpack [root] [files...]     restore originals, remove .br files
//
// With no file list, eligible text files are auto-discovered under root:
//   index.html, assets/**/*.{css,js}, data/**/*.{js,css,json}
// Files whose brotli output does not save at least MIN_SAVING (5%) are skipped.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const MIN_SAVING = 0.05; // skip files that save less than 5%
const DISCOVER_RE = [
  /^index\.html$/,
  /^assets[\\/].*\.(css|js)$/,
  /^data[\\/].*\.(js|css|json)$/,
];

const args = process.argv.slice(2);
let mode = "pack";
if (args[0] === "pack" || args[0] === "unpack") mode = args.shift();
const root = path.resolve(args.shift() || ".");
const given = args;

const fmt = (n) => String(n).padStart(12);
const pct = (a, b) => ((1 - b / a) * 100).toFixed(1).padStart(5) + "%";

function walk(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.isFile()) out.push(p);
  }
  return out;
}

function discover() {
  const rel = (p) => path.relative(root, p).split(path.sep).join("/");
  return walk(root)
    .filter((p) => {
      const r = rel(p);
      if (r.endsWith(".br")) return false;
      return DISCOVER_RE.some((re) => re.test(r));
    })
    .sort();
}

// Compress in both TEXT and GENERIC mode and keep whichever is smaller.
function compress(buf) {
  const common = {
    [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
    [zlib.constants.BROTLI_PARAM_LGWIN]: 24,
    [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
  };
  const text = zlib.brotliCompressSync(buf, {
    params: { ...common, [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT },
  });
  const generic = zlib.brotliCompressSync(buf, {
    params: { ...common, [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_GENERIC },
  });
  return text.length <= generic.length
    ? { data: text, mode: "text" }
    : { data: generic, mode: "generic" };
}

function pack(files) {
  console.log("PACK", root);
  console.log("file".padEnd(52) + "original".padStart(12) + "packed".padStart(12) + "saving".padStart(7) + "  mode");
  let totalOrig = 0;
  let totalPacked = 0;
  let packedCount = 0;
  let skipped = 0;

  for (const file of files) {
    const rel = path.relative(root, file).split(path.sep).join("/");
    if (rel.endsWith(".br")) continue;
    if (!fs.existsSync(file)) {
      console.log(rel.padEnd(52) + "  missing");
      continue;
    }
    const orig = fs.readFileSync(file);
    if (orig.length === 0) {
      console.log(rel.padEnd(52) + "  empty, skipped");
      skipped++;
      continue;
    }
    const { data, mode: cmode } = compress(orig);
    const saving = 1 - data.length / orig.length;
    if (saving < MIN_SAVING) {
      console.log(rel.padEnd(52) + fmt(orig.length) + fmt(data.length) + pct(orig.length, data.length) + "  skip (<5%)");
      skipped++;
      continue;
    }
    // Verify the packed bytes decode back to the original before deleting anything.
    const check = zlib.brotliDecompressSync(data);
    if (!check.equals(orig)) {
      console.error(`verify failed, keeping original: ${rel}`);
      skipped++;
      continue;
    }
    const brPath = file + ".br";
    const tmp = brPath + ".tmp";
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, brPath);
    fs.unlinkSync(file);
    console.log(rel.padEnd(52) + fmt(orig.length) + fmt(data.length) + pct(orig.length, data.length) + "  " + cmode);
    totalOrig += orig.length;
    totalPacked += data.length;
    packedCount++;
  }
  console.log(
    `${packedCount} files packed, ${skipped} skipped; ` +
      `${totalOrig} -> ${totalPacked} B, saved ${totalOrig - totalPacked} B (${totalOrig ? pct(totalOrig, totalPacked).trim() : "0%"})`
  );
}

function unpack(files) {
  console.log("UNPACK", root);
  console.log("file".padEnd(52) + "packed".padStart(12) + "restored".padStart(12));
  let count = 0;
  let packedTotal = 0;
  let restoredTotal = 0;
  for (const file of files) {
    const brPath = file.endsWith(".br") ? file : file + ".br";
    if (!fs.existsSync(brPath)) {
      console.log(path.relative(root, brPath).padEnd(52) + "  missing");
      continue;
    }
    const data = fs.readFileSync(brPath);
    const orig = zlib.brotliDecompressSync(data);
    const out = brPath.slice(0, -3);
    fs.writeFileSync(out, orig);
    fs.unlinkSync(brPath);
    console.log(path.relative(root, out).padEnd(52) + fmt(data.length) + fmt(orig.length));
    count++;
    packedTotal += data.length;
    restoredTotal += orig.length;
  }
  console.log(`${count} files restored; ${packedTotal} -> ${restoredTotal} B`);
}

const explicit = given.map((f) => path.resolve(root, f));
if (mode === "pack") pack(explicit.length ? explicit : discover());
else unpack(explicit.length ? explicit : walk(root).filter((p) => p.endsWith(".br")).sort());
