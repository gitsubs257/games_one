import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const gameDataDir = path.join(rootDir, "game-data");

const MIME_TYPES = new Map([
  [".wasm", "application/wasm"],
  [".js", "application/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".ogg", "audio/ogg"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".svg", "image/svg+xml"],
  [".txd", "application/octet-stream"],
  [".dff", "application/octet-stream"],
  [".data", "application/octet-stream"],
]);

function serveGameDataMiddleware() {
  return (req, res, next) => {
    const reqPath = decodeURIComponent((req.url || "/").split("?")[0]);
    if (!reqPath.startsWith("/vcbr/") && !reqPath.startsWith("/vcsky/")) {
      return next();
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      return next();
    }

    const rel = reqPath.replace(/^\/+/, "");
    const target = path.resolve(gameDataDir, rel);
    if (!target.startsWith(gameDataDir + path.sep) || !fs.existsSync(target)) {
      res.statusCode = 404;
      res.end("Not found");
      return;
    }

    const stat = fs.statSync(target);
    if (!stat.isFile()) {
      res.statusCode = 404;
      res.end("Not found");
      return;
    }

    const ext = path.extname(target).toLowerCase();
    const mime = MIME_TYPES.get(ext) || "application/octet-stream";
    const ae = req.headers["accept-encoding"] || "";
    const rangeHeader = req.headers.range;

    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", mime);
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");

    if (!rangeHeader && /\bbr\b/i.test(ae) && fs.existsSync(`${target}.br`)) {
      const brPath = `${target}.br`;
      const brStat = fs.statSync(brPath);
      res.setHeader("Content-Encoding", "br");
      res.setHeader("Vary", "Accept-Encoding");
      res.setHeader("Content-Length", String(brStat.size));
      if (req.method === "HEAD") {
        res.statusCode = 200;
        res.end();
        return;
      }
      fs.createReadStream(brPath).pipe(res);
      return;
    }

    if (rangeHeader) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
      if (match) {
        let start = match[1] === "" ? 0 : Number(match[1]);
        let end = match[2] === "" ? stat.size - 1 : Math.min(stat.size - 1, Number(match[2]));
        if (match[1] === "" && match[2] !== "") {
          start = Math.max(0, stat.size - Number(match[2]));
          end = stat.size - 1;
        }
        if (start <= end && start >= 0 && end < stat.size) {
          res.statusCode = 206;
          res.setHeader("Content-Range", `bytes ${start}-${end}/${stat.size}`);
          res.setHeader("Content-Length", String(end - start + 1));
          if (req.method === "HEAD") {
            res.end();
            return;
          }
          fs.createReadStream(target, { start, end }).pipe(res);
          return;
        }
      }
    }

    res.setHeader("Content-Length", String(stat.size));
    if (req.method === "HEAD") {
      res.statusCode = 200;
      res.end();
      return;
    }
    fs.createReadStream(target).pipe(res);
  };
}

export default defineConfig({
  base: "/",
  server: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
  plugins: [
    {
      name: "serve-game-data",
      configureServer(server) {
        server.middlewares.use(serveGameDataMiddleware());
      },
      configurePreviewServer(server) {
        server.middlewares.use(serveGameDataMiddleware());
      },
    },
  ],
});
