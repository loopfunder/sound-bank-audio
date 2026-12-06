// Pure-JS STORE-mode ZIP archive builder (RFC / PKZIP compatible, zero external dependencies).
// Works identically in browser and Node environments using Uint8Array, DataView, and TextEncoder.

const encoder = new TextEncoder();

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === 'string') return encoder.encode(data);
  throw new TypeError('ZIP entry data must be a Uint8Array, ArrayBuffer, typed view, or string');
}

export function crc32(input) {
  const bytes = toUint8Array(input);
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function sanitizeZipPath(name) {
  if (typeof name !== 'string' || !name.trim()) {
    throw new Error('ZIP entry name must be a non-empty string');
  }
  const normalized = name.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = normalized.split('/').filter((part) => part.length > 0 && part !== '.');
  if (!parts.length || parts.some((part) => part === '..')) {
    throw new Error(`Unsafe ZIP entry path: ${name}`);
  }
  return parts.join('/');
}

function encodeDosTimestamp(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    // 1980-01-01 00:00:00 (deterministic baseline)
    return { dosTime: 0, dosDate: (0 << 9) | (1 << 5) | 1 };
  }
  const year = Math.max(1980, Math.min(2107, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = Math.floor(date.getUTCSeconds() / 2);
  return {
    dosTime: ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f),
    dosDate: (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f),
  };
}

/**
 * Builds an uncompressed (STORE, method 0) ZIP archive from an array of `{ name, data }` entries.
 * Returns a Uint8Array starting with PK\x03\x04 (for non-empty archives) and ending with EOCD.
 */
export function buildStoreZip(entries, { date = null } = {}) {
  if (!Array.isArray(entries)) {
    throw new TypeError('entries must be an array');
  }

  const { dosTime, dosDate } = encodeDosTimestamp(date);
  const prepared = [];
  const seenNames = new Set();
  let localSectionBytes = 0;
  let centralSectionBytes = 0;

  for (const entry of entries) {
    const cleanName = sanitizeZipPath(entry.name);
    if (seenNames.has(cleanName)) {
      throw new Error(`Duplicate ZIP entry name: ${cleanName}`);
    }
    seenNames.add(cleanName);

    const nameBytes = encoder.encode(cleanName);
    const dataBytes = toUint8Array(entry.data);
    const checksum = crc32(dataBytes);
    const localOffset = localSectionBytes;

    prepared.push({
      nameBytes,
      dataBytes,
      checksum,
      localOffset,
    });

    localSectionBytes += 30 + nameBytes.length + dataBytes.length;
    centralSectionBytes += 46 + nameBytes.length;
  }

  const totalBytes = localSectionBytes + centralSectionBytes + 22;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  // 1. Write local file headers + raw payloads (STORE method 0)
  let pos = 0;
  for (const item of prepared) {
    view.setUint32(pos, 0x04034b50, true); // Local file header signature (PK\x03\x04)
    view.setUint16(pos + 4, 20, true); // Version needed to extract (2.0)
    view.setUint16(pos + 6, 0x0800, true); // General purpose flag: UTF-8 filename
    view.setUint16(pos + 8, 0, true); // Compression method: 0 (STORE)
    view.setUint16(pos + 10, dosTime, true);
    view.setUint16(pos + 12, dosDate, true);
    view.setUint32(pos + 14, item.checksum, true);
    view.setUint32(pos + 18, item.dataBytes.length, true); // Compressed size
    view.setUint32(pos + 22, item.dataBytes.length, true); // Uncompressed size
    view.setUint16(pos + 26, item.nameBytes.length, true);
    view.setUint16(pos + 28, 0, true); // Extra field length
    pos += 30;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
    out.set(item.dataBytes, pos);
    pos += item.dataBytes.length;
  }

  // 2. Write central directory records
  const centralOffset = pos;
  for (const item of prepared) {
    view.setUint32(pos, 0x02014b50, true); // Central directory signature (PK\x01\x02)
    view.setUint16(pos + 4, (3 << 8) | 20, true); // Version made by: Unix, 2.0
    view.setUint16(pos + 6, 20, true); // Version needed to extract
    view.setUint16(pos + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(pos + 10, 0, true); // Compression method: STORE
    view.setUint16(pos + 12, dosTime, true);
    view.setUint16(pos + 14, dosDate, true);
    view.setUint32(pos + 16, item.checksum, true);
    view.setUint32(pos + 20, item.dataBytes.length, true);
    view.setUint32(pos + 24, item.dataBytes.length, true);
    view.setUint16(pos + 28, item.nameBytes.length, true);
    view.setUint16(pos + 30, 0, true); // Extra length
    view.setUint16(pos + 32, 0, true); // Comment length
    view.setUint16(pos + 34, 0, true); // Disk number start
    view.setUint16(pos + 36, 0, true); // Internal attributes
    view.setUint32(pos + 38, (0o100644 << 16) >>> 0, true); // External file attributes (-rw-r--r--)
    view.setUint32(pos + 42, item.localOffset, true);
    pos += 46;
    out.set(item.nameBytes, pos);
    pos += item.nameBytes.length;
  }

  // 3. Write End of Central Directory (EOCD) record
  view.setUint32(pos, 0x06054b50, true); // EOCD signature (PK\x05\x06)
  view.setUint16(pos + 4, 0, true); // Number of this disk
  view.setUint16(pos + 6, 0, true); // Disk where central directory starts
  view.setUint16(pos + 8, prepared.length, true); // Entries on this disk
  view.setUint16(pos + 10, prepared.length, true); // Total entries
  view.setUint32(pos + 12, centralSectionBytes, true); // Central directory byte length
  view.setUint32(pos + 16, centralOffset, true); // Central directory offset
  view.setUint16(pos + 20, 0, true); // ZIP file comment length

  return out;
}
