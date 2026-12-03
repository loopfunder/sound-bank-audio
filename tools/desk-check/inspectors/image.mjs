// Reference Rung 2 Image Inspector (pure Node 22 standard library, zero native deps).
// Supports PNG (full IHDR + bounded IDAT inflate + scanline unfilter + RGB/RGBA/Gray/Indexed decode)
// and WebP (RIFF/WEBP VP8/VP8L/VP8X header dimension check).
// Checks: format magic, dimensions, aspect ratio, colour budget, and 64-bit dHash perceptual similarity.
import { inflateSync } from 'node:zlib';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_DECODED_PIXELS = 4096 * 4096;
const MAX_INFLATE_BYTES = 64 * 1024 * 1024;

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf) {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) return null;
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette = null;
  const idatChunks = [];
  let sawIhdr = false;
  let sawIend = false;

  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) throw new Error('truncated PNG chunk');
    const data = buf.subarray(dataStart, dataEnd);
    offset = dataEnd + 4;

    if (type === 'IHDR') {
      if (len !== 13) throw new Error('invalid PNG IHDR length');
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      const compression = data[10];
      const filter = data[11];
      interlace = data[12];
      if (compression !== 0 || filter !== 0) throw new Error('unsupported PNG compression or filter method');
      if (width < 1 || height < 1 || width * height > MAX_DECODED_PIXELS) {
        throw new Error(`PNG dimensions ${width}x${height} exceed decoder safety ceiling`);
      }
      sawIhdr = true;
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }
  }
  if (!sawIhdr || !sawIend || !idatChunks.length) throw new Error('incomplete PNG structure');
  if (interlace !== 0) throw new Error('interlaced PNG is not supported');
  if (bitDepth !== 8) throw new Error(`unsupported PNG bit depth ${bitDepth} (expected 8)`);

  const channelsByType = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const bpp = channelsByType[colorType];
  if (!bpp) throw new Error(`unsupported PNG color type ${colorType}`);

  const stride = width * bpp;
  const expectedRaw = height * (1 + stride);
  if (expectedRaw > MAX_INFLATE_BYTES) throw new Error('PNG raw image exceeds decompression budget');

  let raw;
  try {
    raw = inflateSync(Buffer.concat(idatChunks), { maxOutputLength: expectedRaw });
  } catch {
    throw new Error('PNG IDAT decompression failed or exceeded safety limit');
  }
  if (raw.length !== expectedRaw) throw new Error('PNG IDAT length does not match dimensions');

  // Unfilter scanlines into contiguous RGB buffer (3 bytes/pixel).
  const prevRow = Buffer.alloc(stride);
  const curRow = Buffer.alloc(stride);
  const rgb = Buffer.alloc(width * height * 3);

  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + stride);
    const filter = raw[rowOff];
    for (let i = 0; i < stride; i++) {
      const xByte = raw[rowOff + 1 + i];
      const a = i >= bpp ? curRow[i - bpp] : 0;
      const b = prevRow[i];
      const c = i >= bpp ? prevRow[i - bpp] : 0;
      let val;
      if (filter === 0) val = xByte;
      else if (filter === 1) val = (xByte + a) & 0xff;
      else if (filter === 2) val = (xByte + b) & 0xff;
      else if (filter === 3) val = (xByte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (xByte + paeth(a, b, c)) & 0xff;
      else throw new Error(`invalid PNG scanline filter ${filter}`);
      curRow[i] = val;
    }
    for (let x = 0; x < width; x++) {
      let r, g, b;
      if (colorType === 2 || colorType === 6) {
        r = curRow[x * bpp];
        g = curRow[x * bpp + 1];
        b = curRow[x * bpp + 2];
      } else if (colorType === 0 || colorType === 4) {
        r = g = b = curRow[x * bpp];
      } else {
        const idx = curRow[x] * 3;
        if (!palette || idx + 2 >= palette.length) throw new Error('PNG palette index out of range');
        r = palette[idx]; g = palette[idx + 1]; b = palette[idx + 2];
      }
      const dst = (y * width + x) * 3;
      rgb[dst] = r; rgb[dst + 1] = g; rgb[dst + 2] = b;
    }
    curRow.copy(prevRow);
  }

  return { format: 'png', width, height, colorType, rgb };
}

function decodeWebpHeader(buf) {
  if (buf.length < 30 || buf.subarray(0, 4).toString('ascii') !== 'RIFF' || buf.subarray(8, 12).toString('ascii') !== 'WEBP') {
    return null;
  }
  const chunk = buf.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8X' && buf.length >= 30) {
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return { format: 'webp', width, height, rgb: null };
  }
  if (chunk === 'VP8L' && buf.length >= 25 && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >>> 14) & 0x3fff) + 1;
    return { format: 'webp', width, height, rgb: null };
  }
  if (chunk === 'VP8 ' && buf.length >= 30 && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { format: 'webp', width, height, rgb: null };
  }
  throw new Error('unsupported or malformed WebP header');
}

// 64-bit difference hash (dHash): downsample to 9x8 grayscale and compare adjacent horizontal pairs.
export function computeDhash64(rgb, width, height) {
  const grid = new Float64Array(9 * 8);
  for (let gy = 0; gy < 8; gy++) {
    const y0 = Math.floor((gy * height) / 8);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / 8));
    for (let gx = 0; gx < 9; gx++) {
      const x0 = Math.floor((gx * width) / 9);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / 9));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const off = (y * width + x) * 3;
          sum += 0.299 * rgb[off] + 0.587 * rgb[off + 1] + 0.114 * rgb[off + 2];
          count += 1;
        }
      }
      grid[gy * 9 + gx] = count ? sum / count : 0;
    }
  }
  let bits = 0n;
  for (let gy = 0; gy < 8; gy++) {
    for (let gx = 0; gx < 8; gx++) {
      bits = (bits << 1n) | (grid[gy * 9 + gx] < grid[gy * 9 + gx + 1] ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, '0');
}

export function hammingDistance64(hexA, hexB) {
  let x = BigInt(`0x${hexA}`) ^ BigInt(`0x${hexB}`);
  let dist = 0;
  while (x > 0n) {
    dist += Number(x & 1n);
    x >>= 1n;
  }
  return dist;
}

export function inspectImage(buf, limits = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) {
    return { ok: false, reason: 'image buffer is empty or truncated' };
  }
  let decoded;
  try {
    decoded = decodePng(buf) ?? decodeWebpHeader(buf);
  } catch (error) {
    return { ok: false, reason: `invalid image: ${error.message}` };
  }
  if (!decoded) return { ok: false, reason: 'unsupported image format (only PNG and WebP are accepted)' };

  const { format, width, height, rgb } = decoded;
  const minW = limits.minWidth ?? 1;
  const maxW = limits.maxWidth ?? 4096;
  const minH = limits.minHeight ?? 1;
  const maxH = limits.maxHeight ?? 4096;
  if (width < minW || width > maxW || height < minH || height > maxH) {
    return { ok: false, reason: `image dimensions ${width}x${height} outside allowed range ${minW}..${maxW} x ${minH}..${maxH}` };
  }
  if (limits.maxAspectRatio !== undefined) {
    const ratio = Math.max(width / height, height / width);
    if (ratio > limits.maxAspectRatio) {
      return { ok: false, reason: `image aspect ratio ${ratio.toFixed(2)} exceeds limit ${limits.maxAspectRatio}` };
    }
  }

  let distinctColors = null;
  let dhash = null;
  if (rgb) {
    // Count distinct RGB triples (capped early if exceeding maxDistinctColors + 1 for speed).
    const cap = limits.maxDistinctColors !== undefined ? limits.maxDistinctColors + 1 : 65536;
    const colors = new Set();
    for (let i = 0; i < rgb.length; i += 3) {
      const key = (rgb[i] << 16) | (rgb[i + 1] << 8) | rgb[i + 2];
      colors.add(key);
      if (colors.size >= cap) break;
    }
    distinctColors = colors.size;
    if (limits.minDistinctColors !== undefined && distinctColors < limits.minDistinctColors) {
      return { ok: false, reason: `image uses only ${distinctColors} distinct colours (minimum ${limits.minDistinctColors})` };
    }
    if (limits.maxDistinctColors !== undefined && distinctColors > limits.maxDistinctColors) {
      return { ok: false, reason: `image exceeds colour budget (${distinctColors} > ${limits.maxDistinctColors})` };
    }
    dhash = computeDhash64(rgb, width, height);
    if (Array.isArray(limits.priorHashes) && limits.priorHashes.length > 0) {
      const minDist = limits.minHammingDistance ?? 8;
      for (const prior of limits.priorHashes) {
        if (typeof prior === 'string' && /^[0-9a-f]{16}$/.test(prior)) {
          const dist = hammingDistance64(dhash, prior);
          if (dist < minDist) {
            return { ok: false, reason: `image is perceptually too similar to an existing piece (dHash distance ${dist} < ${minDist})` };
          }
        }
      }
    }
  }

  return { ok: true, format, width, height, distinctColors, dhash };
}
