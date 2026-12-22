#!/usr/bin/env node
// Fast multi-threaded PC-to-Web asset converter for GTA: Vice City.
// Usage: node scripts/convert-pc-fast.mjs <install-folder> <out-folder>

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, readdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { brotliCompress, constants as zlibConstants } from "node:zlib";
import { promisify } from "node:util";
import manifest from "../src/convert/manifest.json" with { type: "json" };
import {
  decodeAdf,
  nearestMp3Rate,
  parseImgDir,
  parseSdt,
  patchSdtRates,
} from "../src/convert/formats.js";
import { FETCHED_DIR, PACKAGE_DATA, PACKAGE_INDEX, createPackageIndex } from "../src/convert/layout.js";
import { indexInstall, validateInstall } from "../src/convert/plan.js";

const brotliAsync = promisify(brotliCompress);

const [installDir, outDir] = process.argv.slice(2);
if (!installDir || !outDir) {
  console.error("usage: node scripts/convert-pc-fast.mjs <install-folder> <out-folder>");
  process.exit(1);
}

const scriptDir = dirname(fileURLToPath(import.meta.url));
const revcDir = join(scriptDir, "..", "public", "revc");

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(relative(installDir, full).split(sep).join("/"));
  }
  return out;
}

function createWorkerPool(size) {
  const workerUrl = new URL("./convert-worker.mjs", import.meta.url);
  const workers = [];
  const queue = [];
  const pending = new Map();
  let nextId = 1;

  for (let i = 0; i < size; i++) {
    const worker = new Worker(workerUrl);
    const state = { worker, busy: false };
    worker.on("message", (msg) => {
      state.busy = false;
      const entry = pending.get(msg.id);
      if (entry) {
        pending.delete(msg.id);
        if (msg.ok) entry.resolve(new Uint8Array(msg.buffer));
        else entry.reject(new Error(msg.error));
      }
      dispatch();
    });
    worker.on("error", (err) => {
      state.busy = false;
      console.error("Worker error:", err);
      dispatch();
    });
    workers.push(state);
  }

  function dispatch() {
    while (queue.length > 0) {
      const idle = workers.find((w) => !w.busy);
      if (!idle) break;
      const item = queue.shift();
      idle.busy = true;
      idle.worker.postMessage(item.payload, item.transfer);
    }
  }

  return {
    run(kind, bytes, rate = 0) {
      return new Promise((resolve, reject) => {
        const id = nextId++;
        const copy = bytes.slice();
        pending.set(id, { resolve, reject });
        queue.push({
          payload: { id, kind, buffer: copy.buffer, rate },
          transfer: [copy.buffer],
        });
        dispatch();
      });
    },
    async close() {
      await Promise.all(workers.map((w) => w.worker.terminate()));
    },
  };
}

const paths = await walk(installDir);
const index = indexInstall(paths);
if (!index) {
  console.error("No models/gta3.img found: this does not look like a Vice City install folder.");
  process.exit(1);
}

const hash = (p) =>
  new Promise((resolve, reject) => {
    const h = createHash("sha256");
    createReadStream(join(installDir, p))
      .on("data", (d) => h.update(d))
      .on("end", () => resolve(h.digest("hex")))
      .on("error", reject);
  });

console.log("Validating PC installation files...");
const { missing, mismatched } = await validateInstall(index, hash);
if (missing.length) {
  console.error("Missing required files:\n  " + missing.join("\n  "));
  process.exit(1);
}
if (mismatched.length) {
  console.warn(`Warning: ${mismatched.length} files differ from known release: ${mismatched.join(", ")}`);
}

const real = (p) => {
  const r = index.get(p);
  if (!r) throw new Error(`Missing file in game folder: ${p}`);
  return r;
};

// Keep heavy archive handles open across reads to avoid thousands of open/close syscalls.
const handles = new Map();
async function getHandle(p) {
  let pending = handles.get(p);
  if (!pending) {
    pending = open(join(installDir, p), "r");
    handles.set(p, pending);
  }
  return pending;
}

async function readAll(p) {
  return new Uint8Array(await readFile(join(installDir, p)));
}

async function readRange(p, offset, size) {
  const fh = await getHandle(p);
  const buf = Buffer.allocUnsafe(size);
  let totalRead = 0;
  while (totalRead < size) {
    const { bytesRead } = await fh.read(buf, totalRead, size - totalRead, offset + totalRead);
    if (bytesRead === 0) break;
    totalRead += bytesRead;
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, totalRead);
}

const out = (p) => join(outDir, ...p.split("/"));
await mkdir(dirname(out(PACKAGE_DATA)), { recursive: true });
await mkdir(out(`${FETCHED_DIR}/audio/sfx.raw`), { recursive: true });
await mkdir(out(`${FETCHED_DIR}/models/gta3.img`), { recursive: true });
await mkdir(out(`${FETCHED_DIR}/anim/cuts.img`), { recursive: true });

const dataSet = new Set(manifest.dataFiles);
const revcSet = new Set(manifest.revcFiles);

const imgEntries = new Map();
for (const img of [
  { prefix: "models/gta3.img/", img: "models/gta3.img", dir: "models/gta3.dir" },
  { prefix: "anim/cuts.img/", img: "anim/cuts.img", dir: "anim/cuts.dir" },
]) {
  const entries = parseImgDir(await readAll(real(img.dir)));
  for (const e of entries) imgEntries.set(img.prefix + e.name, { img: img.img, ...e });
}

const audio = [...index.keys()].filter(
  (p) => p.startsWith("audio/") && /\.(wav|mp3|adf)$/.test(p) && !dataSet.has(p),
);
const sdtBytes = await readAll(real("audio/sfx.sdt"));
const sfx = parseSdt(sdtBytes);
const rates = sfx.map((e) => nearestMp3Rate(e.rate));

const fetchedImg = [...imgEntries.keys()].filter((p) => !dataSet.has(p));
const total = manifest.dataFiles.length + fetchedImg.length + audio.length + sfx.length;
let done = 0;
const started = Date.now();

function report() {
  if (done % 250 === 0 || done === total) {
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    process.stdout.write(`\rConverted ${done}/${total} assets (${secs}s)`);
  }
}

const poolSize = Math.max(2, Math.min(8, os.availableParallelism?.() ?? os.cpus().length));
console.log(`Converting ${total} assets using ${poolSize} worker threads...`);
const pool = createWorkerPool(poolSize);

// 1. Encode sfx.raw slices to MP3 in parallel batches
const sfxRawPath = real("audio/sfx.raw");
const BATCH = 64;
for (let i = 0; i < sfx.length; i += BATCH) {
  const slice = sfx.slice(i, i + BATCH);
  await Promise.all(
    slice.map(async (entry, idx) => {
      const n = i + idx;
      const pcmBytes = await readRange(sfxRawPath, entry.offset, entry.size);
      const mp3Bytes = await pool.run("sfx", pcmBytes, entry.rate);
      await writeFile(out(`${FETCHED_DIR}/audio/sfx.raw/${n}.mp3`), mp3Bytes);
      done++;
      report();
    }),
  );
}

// 2. Build core preload package (vc-sky-en-v6.data + vc-sky-en-v6.json)
const dataChunks = [];
const packageIndex = createPackageIndex();
for (const p of manifest.dataFiles) {
  let bytes;
  if (revcSet.has(p)) {
    bytes = new Uint8Array(await readFile(join(revcDir, p)));
  } else if (p === "audio/sfx.sdt") {
    bytes = patchSdtRates(sdtBytes, rates);
  } else if (imgEntries.has(p)) {
    const entry = imgEntries.get(p);
    bytes = await readRange(real(entry.img), entry.offset, entry.size);
  } else if (p.endsWith(".adf")) {
    bytes = decodeAdf(await readAll(real(p)));
  } else if (p.startsWith("text/") && p.endsWith(".gxt") && !index.has(p)) {
    bytes = await readAll(real("text/american.gxt"));
  } else {
    bytes = await readAll(real(p));
  }
  packageIndex.add(p, bytes.length);
  dataChunks.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  done++;
  report();
}

const packageBuf = Buffer.concat(dataChunks);
await writeFile(out(PACKAGE_DATA), packageBuf);
const indexJson = JSON.stringify(packageIndex);
await writeFile(out(PACKAGE_INDEX), indexJson);

// 3. Extract remaining IMG assets (gta3.img & cuts.img) in parallel batches
const madeDirs = new Set([
  out(`${FETCHED_DIR}/audio/sfx.raw`),
  out(`${FETCHED_DIR}/models/gta3.img`),
  out(`${FETCHED_DIR}/anim/cuts.img`),
]);

async function writeFetched(relPath, bytes) {
  const target = out(`${FETCHED_DIR}/${relPath}`);
  const dir = dirname(target);
  if (!madeDirs.has(dir)) {
    await mkdir(dir, { recursive: true });
    madeDirs.add(dir);
  }
  await writeFile(target, bytes);
}

for (let i = 0; i < fetchedImg.length; i += BATCH) {
  const slice = fetchedImg.slice(i, i + BATCH);
  await Promise.all(
    slice.map(async (p) => {
      const entry = imgEntries.get(p);
      const bytes = await readRange(real(entry.img), entry.offset, entry.size);
      await writeFetched(p, bytes);
      done++;
      report();
    }),
  );
}

// 4. Convert audio (.adf -> mp3, .wav -> mp3, .mp3 -> copy) in parallel batches
for (let i = 0; i < audio.length; i += BATCH) {
  const slice = audio.slice(i, i + BATCH);
  await Promise.all(
    slice.map(async (p) => {
      const raw = await readAll(real(p));
      let outBytes;
      if (p.endsWith(".adf")) {
        outBytes = decodeAdf(raw);
      } else if (p.endsWith(".wav")) {
        outBytes = await pool.run("wav", raw);
      } else {
        outBytes = raw;
      }
      await writeFetched(p, outBytes);
      done++;
      report();
    }),
  );
}

process.stdout.write("\n");
await pool.close();
for (const pendingFh of handles.values()) {
  const fh = await pendingFh;
  await fh.close();
}

// 5. Pre-compress core package & index with Brotli for instant over-the-wire transfer
console.log("Pre-compressing core package with Brotli (quality 6 for speed + size)...");
const [brData, brIndex] = await Promise.all([
  brotliAsync(packageBuf, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 } }),
  brotliAsync(Buffer.from(indexJson), { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 } }),
]);
await writeFile(out(`${PACKAGE_DATA}.br`), brData);
await writeFile(out(`${PACKAGE_INDEX}.br`), brIndex);

const rawSize = (await stat(out(PACKAGE_DATA))).size;
const brSize = brData.length;
console.log(
  `Done in ${((Date.now() - started) / 1000).toFixed(1)}s. ` +
    `Package: ${(rawSize / 1e6).toFixed(1)} MB (${(brSize / 1e6).toFixed(1)} MB Brotli), ` +
    `${packageIndex.count} preloaded files, ${total - packageIndex.count} streamed assets.`,
);
