import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(rootDir, "dist");
const gameDataDir = path.join(rootDir, "game-data");

const PORT = Number(process.env.PORT || process.argv[2] || 3000);
const HOST = process.env.HOST || "0.0.0.0";

const MIME_TYPES = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "application/javascript; charset=utf-8"],
  [".mjs", "application/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".ico", "image/x-icon"],
  [".txt", "text/plain; charset=utf-8"],
  [".ini", "text/plain; charset=utf-8"],
  [".ttf", "font/ttf"],
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".ogg", "audio/ogg"],
]);

// Extensions that benefit from HTTP compression on the wire.
// Audio (.mp3/.ogg) and images (.png/.jpg/.webp) are already compressed.
const COMPRESSIBLE_EXTS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".json",
  ".wasm",
  ".svg",
  ".txt",
  ".ini",
  ".dff",
  ".txd",
  ".col",
  ".ifp",
  ".dat",
  ".ide",
  ".ipl",
  ".cfg",
  ".scm",
  ".gxt",
  ".zon",
  ".sdt",
  ".data",
  ".ttf",
]);

function makeEtag(stat) {
  return `"${stat.size.toString(16)}-${Math.trunc(stat.mtimeMs).toString(16)}"`;
}

function getCacheControl(urlPath) {
  if (urlPath === "/" || urlPath === "/index.html" || urlPath === "/sw.js" || urlPath === "/manifest.json") {
    return "no-cache";
  }
  if (
    urlPath.startsWith("/assets/") ||
    urlPath.startsWith("/vcbr/") ||
    urlPath.startsWith("/vcsky/") ||
    urlPath.startsWith("/engine/") ||
    urlPath.startsWith("/revc/")
  ) {
    return "public, max-age=31536000, immutable";
  }
  return "public, max-age=3600";
}

function resolveTarget(urlPath) {
  const clean = urlPath.replace(/^\/+/, "");
  if (urlPath.startsWith("/vcbr/") || urlPath.startsWith("/vcsky/")) {
    const candidate = path.resolve(gameDataDir, clean);
    if (!candidate.startsWith(gameDataDir + path.sep)) return null;
    return candidate;
  }

  let rel = clean || "index.html";
  let candidate = path.resolve(distDir, rel);
  if (!candidate.startsWith(distDir + path.sep) && candidate !== distDir) return null;

  if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
    candidate = path.join(candidate, "index.html");
  }
  if (!fs.existsSync(candidate) && !path.extname(rel)) {
    candidate = path.join(distDir, "index.html");
  }
  return candidate;
}

function parseRange(rangeHeader, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader || "");
  if (!match) return null;
  let start = match[1] === "" ? null : Number(match[1]);
  let end = match[2] === "" ? null : Number(match[2]);
  if (start === null && end === null) return null;
  if (start === null) {
    start = Math.max(0, size - end);
    end = size - 1;
  } else if (end === null || end >= size) {
    end = size - 1;
  }
  if (start > end || start < 0 || end >= size) return null;
  return { start, end };
}

function setSecurityHeaders(res) {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("X-Content-Type-Options", "nosniff");
}

const server = http.createServer(async (req, res) => {
  try {
    const urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
    setSecurityHeaders(res);

    if (urlPath === "/health") {
      const hasPkg = fs.existsSync(path.join(gameDataDir, "vcbr", "vc-sky-en-v6.data"));
      const hasDist = fs.existsSync(path.join(distDir, "index.html"));
      const payload = JSON.stringify({
        ok: hasPkg && hasDist,
        gameAssetsReady: hasPkg,
        distReady: hasDist,
        uptimeSeconds: Math.round(process.uptime()),
      });
      res.writeHead(hasPkg && hasDist ? 200 : 503, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(payload);
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" });
      res.end("Method Not Allowed");
      return;
    }

    const target = resolveTarget(urlPath);
    if (!target) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    let stat;
    try {
      stat = await fsp.stat(target);
      if (!stat.isFile()) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
    } catch {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const ext = path.extname(target).toLowerCase();
    const mime = MIME_TYPES.get(ext) || "application/octet-stream";
    const etag = makeEtag(stat);
    const cacheControl = getCacheControl(urlPath);

    res.setHeader("Content-Type", mime);
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", cacheControl);
    res.setHeader("Accept-Ranges", "bytes");

    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304);
      res.end();
      return;
    }

    if (req.method === "HEAD") {
      res.setHeader("Content-Length", String(stat.size));
      res.writeHead(200);
      res.end();
      return;
    }

    const rangeHeader = req.headers.range;
    if (rangeHeader) {
      const range = parseRange(rangeHeader, stat.size);
      if (!range) {
        res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        "Content-Range": `bytes ${range.start}-${range.end}/${stat.size}`,
        "Content-Length": String(range.end - range.start + 1),
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(target, { start: range.start, end: range.end }).pipe(res);
      return;
    }

    const acceptEncoding = String(req.headers["accept-encoding"] || "");
    const wantsBr = /\bbr\b/i.test(acceptEncoding);
    const wantsGzip = /\bgzip\b/i.test(acceptEncoding);

    // 1. Pre-compressed static file on disk (.br or .gz) -> 0% runtime CPU overhead
    if (wantsBr && fs.existsSync(`${target}.br`)) {
      const brPath = `${target}.br`;
      const brStat = await fsp.stat(brPath);
      res.setHeader("Content-Encoding", "br");
      res.setHeader("Vary", "Accept-Encoding");
      res.setHeader("Content-Length", String(brStat.size));
      res.writeHead(200);
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(brPath).pipe(res);
      return;
    }

    if (wantsGzip && fs.existsSync(`${target}.gz`)) {
      const gzPath = `${target}.gz`;
      const gzStat = await fsp.stat(gzPath);
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Vary", "Accept-Encoding");
      res.setHeader("Content-Length", String(gzStat.size));
      res.writeHead(200);
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(gzPath).pipe(res);
      return;
    }

    // 2. Stream-compress uncompressed compressible game assets (models/textures/configs)
    if (req.method === "GET" && stat.size >= 1024 && COMPRESSIBLE_EXTS.has(ext) && (wantsBr || wantsGzip)) {
      res.setHeader("Vary", "Accept-Encoding");
      if (wantsBr) {
        res.setHeader("Content-Encoding", "br");
        res.writeHead(200);
        fs.createReadStream(target)
          .pipe(zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }))
          .pipe(res);
        return;
      }
      res.setHeader("Content-Encoding", "gzip");
      res.writeHead(200);
      fs.createReadStream(target)
        .pipe(zlib.createGzip({ level: 4 }))
        .pipe(res);
      return;
    }

    // 3. Raw zero-copy stream (e.g., MP3 audio or HEAD requests)
    res.setHeader("Content-Length", String(stat.size));
    res.writeHead(200);
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(target).pipe(res);
  } catch (err) {
    console.error("[server error]", err);
    if (!res.headersSent) {
      res.writeHead(500);
      res.end("Internal Server Error");
    }
  }
});

server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

server.listen(PORT, HOST, () => {
  const hasPkg = fs.existsSync(path.join(gameDataDir, "vcbr", "vc-sky-en-v6.data"));
  const hasDist = fs.existsSync(path.join(distDir, "index.html"));
  console.log(`GTA: Vice City Web Server listening on http://localhost:${PORT}`);
  console.log(`  dist ready:        ${hasDist}`);
  console.log(`  game-data ready:   ${hasPkg}`);
});
