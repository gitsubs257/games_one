import { parentPort } from "node:worker_threads";
import { decodeWav, encodeMp3, pcm16 } from "../src/convert/formats.js";

parentPort.on("message", (task) => {
  try {
    const { id, kind, buffer, rate } = task;
    const raw = new Uint8Array(buffer);
    let bytes;
    if (kind === "sfx") {
      bytes = encodeMp3(pcm16(raw), rate).bytes;
    } else if (kind === "wav") {
      const decoded = decodeWav(raw);
      bytes = encodeMp3(decoded.samples, decoded.rate).bytes;
    } else {
      throw new Error(`Unknown conversion task kind: ${kind}`);
    }
    const copy = bytes.slice();
    parentPort.postMessage({ id, ok: true, buffer: copy.buffer }, [copy.buffer]);
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
});
