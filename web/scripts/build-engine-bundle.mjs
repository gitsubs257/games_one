import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const modulesDir = join(root, "public", "modules");
const outFile = join(root, "public", "engine", "engine-bundle.js");

// Exact execution order required by public/index.js
const MODULE_ORDER = [
  "runtime.js",
  "loader.js",
  "fs.js",
  "audio.js",
  "graphics.js",
  "events.js",
  "fetch.js",
  "asm_consts/en.js",
  "main.js",
];

const parts = await Promise.all(
  MODULE_ORDER.map(async (rel) => {
    const content = await readFile(join(modulesDir, rel), "utf8");
    return `/* === modules/${rel} === */\n${content}\n`;
  }),
);

await writeFile(outFile, parts.join("\n"), "utf8");
console.log(`Built ${outFile} from ${MODULE_ORDER.length} modules (${(parts.join("\n").length / 1024).toFixed(1)} KB).`);
