import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import { promisify } from "node:util";

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = join(root, "dist");

const COMPRESSIBLE_EXTS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".json",
  ".svg",
  ".txt",
  ".wasm",
  ".ini",
  ".txd",
  ".scm",
  ".ttf",
]);

async function walk(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(full)));
    else files.push(full);
  }
  return files;
}

const files = await walk(distDir);
let compressedCount = 0;
let savedBytes = 0;

for (const file of files) {
  const ext = extname(file).toLowerCase();
  if (!COMPRESSIBLE_EXTS.has(ext)) continue;
  const info = await stat(file);
  if (info.size < 1024) continue;

  const raw = await readFile(file);
  const [br, gz] = await Promise.all([
    brotliAsync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 9 } }),
    gzipAsync(raw, { level: 9 }),
  ]);

  if (br.length < raw.length * 0.95) {
    await writeFile(`${file}.br`, br);
  }
  if (gz.length < raw.length * 0.95) {
    await writeFile(`${file}.gz`, gz);
  }
  compressedCount++;
  savedBytes += Math.max(0, raw.length - br.length);
}

console.log(
  `Pre-compressed ${compressedCount} dist assets (saved ${(savedBytes / (1024 * 1024)).toFixed(2)} MB via Brotli).`,
);
