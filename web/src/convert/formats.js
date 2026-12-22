// Vice City PC file formats, as pure functions over Uint8Array.

import { Mp3Encoder } from "@breezystack/lamejs";

const SECTOR = 2048;

// IMG v1 .dir: 32-byte entries (offset, size in sectors, name).
export function parseImgDir(dir) {
  const view = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
  const entries = [];
  for (let i = 0; i + 32 <= dir.byteLength; i += 32) {
    const offset = view.getUint32(i, true) * SECTOR;
    const size = view.getUint32(i + 4, true) * SECTOR;
    let end = i + 8;
    while (end < i + 32 && dir[end] !== 0) end++;
    const name = String.fromCharCode(...dir.subarray(i + 8, end)).toLowerCase();
    entries.push({ name, offset, size });
  }
  return entries;
}

// .adf radio: MP3 XORed with 0x22.
export function decodeAdf(bytes) {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ 0x22;
  return out;
}

// sfx.sdt: 20-byte entries, slices of sfx.raw (16-bit mono PCM).
export function parseSdt(sdt) {
  const view = new DataView(sdt.buffer, sdt.byteOffset, sdt.byteLength);
  const entries = [];
  for (let i = 0; i + 20 <= sdt.byteLength; i += 20) {
    entries.push({
      offset: view.getUint32(i, true),
      size: view.getUint32(i + 4, true),
      rate: view.getUint32(i + 8, true),
    });
  }
  return entries;
}

// Rates, sizes and loop offsets must match the encoded MP3 chunks.
export function patchSdtRates(sdt, rates) {
  const out = sdt.slice();
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  for (let n = 0; n < rates.length; n++) {
    const base = n * 20;
    if (base + 20 > out.byteLength) break;
    const origSize = view.getUint32(base + 4, true);
    const origRate = view.getUint32(base + 8, true);
    const newRate = rates[n];
    view.setUint32(base + 8, newRate, true);
    if (origRate > 0 && newRate > 0 && newRate !== origRate && origSize > 0) {
      const origSamples = origSize >> 1;
      const newSamples = Math.max(1, Math.round((origSamples * newRate) / origRate));
      const newSize = newSamples * 2;
      const maxByte = Math.max(0, newSize - 2);
      view.setUint32(base + 4, newSize, true);
      const loopStart = view.getInt32(base + 12, true);
      const loopEnd = view.getInt32(base + 16, true);
      let scaledEnd = -1;
      if (loopEnd >= 0) {
        scaledEnd = Math.min(
          maxByte,
          Math.max(0, Math.round(((loopEnd >> 1) * newRate) / origRate) * 2),
        );
        view.setInt32(base + 16, scaledEnd, true);
      }
      if (loopStart >= 0) {
        let scaledStart = Math.min(
          maxByte,
          Math.max(0, Math.round(((loopStart >> 1) * newRate) / origRate) * 2),
        );
        if (scaledEnd > 0 && scaledStart >= scaledEnd) {
          scaledStart = Math.max(0, scaledEnd - 2);
        }
        view.setInt32(base + 12, scaledStart, true);
      }
    }
  }
  return out;
}

const MP3_RATES = [8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000];

// Ties go to the higher rate.
export function nearestMp3Rate(rate) {
  let best = MP3_RATES[0];
  for (const r of MP3_RATES) {
    if (Math.abs(r - rate) <= Math.abs(best - rate)) best = r;
  }
  return best;
}

export function resample(samples, from, to) {
  if (from === to) return samples;
  const length = Math.max(1, Math.round((samples.length * to) / from));
  const out = new Int16Array(length);
  const step = from / to;
  for (let i = 0; i < length; i++) {
    const pos = i * step;
    const j = Math.floor(pos);
    const a = samples[Math.min(j, samples.length - 1)];
    const b = samples[Math.min(j + 1, samples.length - 1)];
    out[i] = Math.round(a + (b - a) * (pos - j));
  }
  return out;
}

const IMA_STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45,
  50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230,
  253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
  1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327,
  3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442,
  11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794,
  32767,
];
const IMA_INDEX = [-1, -1, -1, -1, 2, 4, 6, 8];

function decodeImaAdpcm(data, blockAlign) {
  const perBlock = (blockAlign - 4) * 2 + 1;
  const blocks = Math.ceil(data.length / blockAlign);
  const out = new Int16Array(blocks * perBlock);
  let n = 0;
  for (let b = 0; b < data.length; b += blockAlign) {
    const end = Math.min(b + blockAlign, data.length);
    if (end - b < 4) break;
    let predictor = (data[b] | (data[b + 1] << 8)) << 16 >> 16;
    let index = Math.min(88, data[b + 2]);
    out[n++] = predictor;
    for (let i = b + 4; i < end; i++) {
      for (const nibble of [data[i] & 15, data[i] >> 4]) {
        const step = IMA_STEPS[index];
        let diff = step >> 3;
        if (nibble & 1) diff += step >> 2;
        if (nibble & 2) diff += step >> 1;
        if (nibble & 4) diff += step;
        predictor += nibble & 8 ? -diff : diff;
        predictor = Math.max(-32768, Math.min(32767, predictor));
        index = Math.max(0, Math.min(88, index + IMA_INDEX[nibble & 7]));
        out[n++] = predictor;
      }
    }
  }
  return out.subarray(0, n);
}

// Mono WAV: PCM 16-bit or IMA ADPCM.
export function decodeWav(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let fmt = null;
  let data = null;
  for (let i = 12; i + 8 <= bytes.byteLength; ) {
    const id = String.fromCharCode(...bytes.subarray(i, i + 4));
    const size = view.getUint32(i + 4, true);
    if (id === "fmt ") {
      fmt = {
        format: view.getUint16(i + 8, true),
        channels: view.getUint16(i + 10, true),
        rate: view.getUint32(i + 12, true),
        blockAlign: view.getUint16(i + 20, true),
      };
    } else if (id === "data") {
      data = bytes.subarray(i + 8, Math.min(i + 8 + size, bytes.byteLength));
    }
    i += 8 + size + (size & 1);
  }
  if (!fmt || !data) throw new Error("not a WAV file");
  if (fmt.channels !== 1) throw new Error(`unsupported WAV: ${fmt.channels} channels`);
  if (fmt.format === 1) return { rate: fmt.rate, samples: pcm16(data) };
  if (fmt.format === 17) {
    return { rate: fmt.rate, samples: decodeImaAdpcm(data, fmt.blockAlign) };
  }
  throw new Error(`unsupported WAV format ${fmt.format}`);
}

export function pcm16(bytes) {
  const samples = new Int16Array(bytes.byteLength >> 1);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < samples.length; i++) samples[i] = dv.getInt16(i * 2, true);
  return samples;
}

const MP3_BITRATES = [
  null,
  [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  null,
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];

const MP3_SAMPLE_RATES = {
  3: [44100, 48000, 32000],
  2: [22050, 24000, 16000],
  0: [11025, 12000, 8000],
};

function bitrateFor(rate) {
  if (rate <= 12000) return 40;
  if (rate === 24000) return 64;
  if (rate < 24000) return 56;
  return 64;
}

function crc16(bytes, length = bytes.length) {
  let crc = 0;
  for (let i = 0; i < length; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
    }
  }
  return crc & 0xffff;
}

function parseMp3FrameHeader(bytes, offset) {
  if (offset + 4 > bytes.length) return null;
  if (bytes[offset] !== 0xff || (bytes[offset + 1] & 0xe0) !== 0xe0) return null;
  const verBits = (bytes[offset + 1] >> 3) & 3;
  const layerBits = (bytes[offset + 1] >> 1) & 3;
  const brIdx = (bytes[offset + 2] >> 4) & 0x0f;
  const srIdx = (bytes[offset + 2] >> 2) & 3;
  const padding = (bytes[offset + 2] >> 1) & 1;
  if (verBits === 1 || layerBits === 0 || brIdx === 0 || brIdx === 15 || srIdx === 3) return null;
  const sampleRates = MP3_SAMPLE_RATES[verBits];
  if (!sampleRates) return null;
  const sr = sampleRates[srIdx];
  const isMpeg1 = verBits === 3;
  let frameSize = 0;
  if (layerBits === 3) {
    const kbps = MP3_BITRATES[1][brIdx];
    frameSize = Math.floor((12 * kbps * 1000) / sr + padding) * 4;
  } else if (layerBits === 2) {
    const kbps = MP3_BITRATES[2][brIdx];
    frameSize = Math.floor((144 * kbps * 1000) / sr) + padding;
  } else {
    const kbps = MP3_BITRATES[isMpeg1 ? 3 : 5][brIdx];
    frameSize = Math.floor(((isMpeg1 ? 144 : 72) * kbps * 1000) / sr) + padding;
  }
  if (frameSize < 4) return null;
  return { verBits, isMpeg1, brIdx, srIdx, padding, sr, frameSize };
}

function countMp3Frames(bytes) {
  let count = 0;
  let off = 0;
  while (off + 4 <= bytes.length) {
    const hdr = parseMp3FrameHeader(bytes, off);
    if (!hdr) break;
    count++;
    off += hdr.frameSize;
  }
  return count;
}

// Builds a spec-compliant CBR LAME "Info" frame so libmpg123 & WebAudio trim exact
// encoder delay (576 samples) and trailing padding without changing playback timing.
function buildLameInfoFrame(audioBytes, pcmLength, kbps) {
  const hdr = parseMp3FrameHeader(audioBytes, 0);
  if (!hdr) return null;
  const audioFrames = countMp3Frames(audioBytes);
  if (audioFrames <= 0) return null;

  const samplesPerFrame = hdr.isMpeg1 ? 1152 : 576;
  const encDelay = 576;
  const totalEncodedSamples = audioFrames * samplesPerFrame;
  const encPadding = Math.max(0, totalEncodedSamples - pcmLength - encDelay);
  if (encPadding > 4095) return null;

  const infoSize = Math.floor(((hdr.isMpeg1 ? 144 : 72) * kbps * 1000) / hdr.sr);
  const sideInfoLen = hdr.isMpeg1 ? 17 : 9;
  const minRequired = 4 + sideInfoLen + 156;
  if (infoSize < minRequired) return null;

  const frame = new Uint8Array(infoSize);
  // Copy MPEG header from first audio frame, clearing protection/padding/private bits.
  frame[0] = audioBytes[0];
  frame[1] = audioBytes[1] | 0x01;
  frame[2] = audioBytes[2] & 0xfc;
  frame[3] = audioBytes[3];

  let p = 4 + sideInfoLen;
  // "Info" (CBR) tag + flags (frames | bytes | toc | vbrScale)
  frame[p++] = 0x49;
  frame[p++] = 0x6e;
  frame[p++] = 0x66;
  frame[p++] = 0x6f;
  frame[p++] = 0x00;
  frame[p++] = 0x00;
  frame[p++] = 0x00;
  frame[p++] = 0x0f;

  const dv = new DataView(frame.buffer);
  // Frame count excludes the Info frame itself.
  dv.setUint32(p, audioFrames, false);
  p += 4;
  dv.setUint32(p, infoSize + audioBytes.length, false);
  p += 4;

  // 100-byte CBR linear seek table
  frame[p++] = 0;
  for (let i = 1; i < 100; i++) {
    frame[p++] = Math.min(255, Math.floor((256 * i) / 100));
  }
  dv.setUint32(p, 50, false);
  p += 4;

  // LAME 3.99r header
  const encoderTag = "LAME3.99r";
  for (let i = 0; i < 9; i++) frame[p++] = encoderTag.charCodeAt(i);
  frame[p++] = 0x01; // revision 0 | CBR
  frame[p++] = 0x00; // lowpass
  p += 8; // replaygain
  frame[p++] = 0x00; // encoding flags
  frame[p++] = Math.min(255, kbps);

  // 12-bit encoder delay + 12-bit encoder padding (24 bits)
  frame[p++] = (encDelay >> 4) & 0xff;
  frame[p++] = ((encDelay & 0x0f) << 4) | ((encPadding >> 8) & 0x0f);
  frame[p++] = encPadding & 0xff;

  frame[p++] = 0x00; // source/stereo/unwise/surround
  frame[p++] = 0x00; // preset
  dv.setUint32(p, audioBytes.length, false);
  p += 4;
  dv.setUint16(p, crc16(audioBytes, audioBytes.length), false);
  p += 2;
  dv.setUint16(p, crc16(frame, p), false);
  return frame;
}

// Returns { bytes, rate } at the nearest MP3 rate with a gapless Info frame.
export function encodeMp3(samples, sourceRate) {
  const rate = nearestMp3Rate(sourceRate);
  const pcm = resample(samples, sourceRate, rate);
  const kbps = bitrateFor(rate);
  const encoder = new Mp3Encoder(1, rate, kbps);
  const parts = [];
  const CHUNK = 1152 * 16;
  for (let i = 0; i < pcm.length; i += CHUNK) {
    const part = encoder.encodeBuffer(pcm.subarray(i, i + CHUNK));
    if (part.length) parts.push(part);
  }
  const tail = encoder.flush();
  if (tail.length) parts.push(tail);
  const audioBytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    audioBytes.set(p, o);
    o += p.length;
  }
  const infoFrame = buildLameInfoFrame(audioBytes, pcm.length, kbps);
  if (!infoFrame) {
    return { bytes: audioBytes, rate };
  }
  const out = new Uint8Array(infoFrame.length + audioBytes.length);
  out.set(infoFrame, 0);
  out.set(audioBytes, infoFrame.length);
  return { bytes: out, rate };
}
