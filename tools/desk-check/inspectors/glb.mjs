// Reference Rung 2 glTF 2.0 Binary (GLB) Inspector (pure Node 22 standard library, zero native deps).
// Checks: GLB magic/version/chunk framing, triangle & vertex budgets, texture count & embedded
// texture dimensions, 3D bounding-box extents, and STRICT zero external URI references.
import { inspectImage } from './image.mjs';

const GLB_MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"
const MAX_JSON_CHUNK = 2 * 1024 * 1024;
const ALLOWED_EXTENSIONS = new Set([
  'KHR_materials_unlit',
  'KHR_materials_emissive_strength',
  'KHR_texture_transform',
  'KHR_mesh_quantization',
]);

export function inspectGlb(buf, limits = {}) {
  if (!Buffer.isBuffer(buf) || buf.length < 20) {
    return { ok: false, reason: 'GLB buffer is empty or truncated' };
  }
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  const declaredLen = buf.readUInt32LE(8);
  if (magic !== GLB_MAGIC || version !== 2) {
    return { ok: false, reason: 'file is not a valid glTF 2.0 binary (GLB)' };
  }
  if (declaredLen !== buf.length) {
    return { ok: false, reason: `GLB header length ${declaredLen} does not match file size ${buf.length}` };
  }

  const jsonLen = buf.readUInt32LE(12);
  const jsonType = buf.readUInt32LE(16);
  if (jsonType !== CHUNK_JSON || jsonLen < 2 || jsonLen > MAX_JSON_CHUNK || 20 + jsonLen > buf.length) {
    return { ok: false, reason: 'GLB JSON chunk is missing, malformed, or oversized' };
  }
  let doc;
  try {
    doc = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  } catch {
    return { ok: false, reason: 'GLB JSON chunk could not be parsed' };
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc) || doc.asset?.version !== '2.0') {
    return { ok: false, reason: 'GLB JSON must declare glTF asset.version 2.0' };
  }

  let binChunk = Buffer.alloc(0);
  const binOffset = 20 + jsonLen;
  if (binOffset < buf.length) {
    if (binOffset + 8 > buf.length) return { ok: false, reason: 'truncated GLB BIN chunk header' };
    const binLen = buf.readUInt32LE(binOffset);
    const binType = buf.readUInt32LE(binOffset + 4);
    if (binType !== CHUNK_BIN || binOffset + 8 + binLen > buf.length) {
      return { ok: false, reason: 'malformed GLB BIN chunk' };
    }
    binChunk = buf.subarray(binOffset + 8, binOffset + 8 + binLen);
  }

  // Strictly forbid ANY external references (buffers[].uri or images[].uri).
  for (const b of doc.buffers ?? []) {
    if (b && Object.hasOwn(b, 'uri') && b.uri !== undefined) {
      return { ok: false, reason: 'GLB must not reference external or URI-encoded buffers' };
    }
  }
  for (const img of doc.images ?? []) {
    if (img && Object.hasOwn(img, 'uri') && img.uri !== undefined) {
      return { ok: false, reason: 'GLB must not reference external or URI-encoded images' };
    }
  }
  for (const ext of [...(doc.extensionsRequired ?? []), ...(doc.extensionsUsed ?? [])]) {
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return { ok: false, reason: `disallowed glTF extension '${ext}'` };
    }
  }

  const accessors = Array.isArray(doc.accessors) ? doc.accessors : [];
  const bufferViews = Array.isArray(doc.bufferViews) ? doc.bufferViews : [];
  const meshes = Array.isArray(doc.meshes) ? doc.meshes : [];
  const textures = Array.isArray(doc.textures) ? doc.textures : [];
  const images = Array.isArray(doc.images) ? doc.images : [];

  let triangles = 0;
  let vertices = 0;
  let minB = [Infinity, Infinity, Infinity];
  let maxB = [-Infinity, -Infinity, -Infinity];
  let hasBounds = false;

  for (const mesh of meshes) {
    for (const prim of mesh?.primitives ?? []) {
      const mode = prim.mode ?? 4; // 4 = TRIANGLES
      const posIdx = prim.attributes?.POSITION;
      const posAcc = Number.isInteger(posIdx) ? accessors[posIdx] : null;
      if (!posAcc || !Number.isInteger(posAcc.count) || posAcc.count < 0) {
        return { ok: false, reason: 'GLB mesh primitive missing valid POSITION accessor' };
      }
      vertices += posAcc.count;
      if (Array.isArray(posAcc.min) && posAcc.min.length === 3 && Array.isArray(posAcc.max) && posAcc.max.length === 3) {
        hasBounds = true;
        for (let axis = 0; axis < 3; axis++) {
          const lo = posAcc.min[axis];
          const hi = posAcc.max[axis];
          if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) {
            return { ok: false, reason: 'GLB POSITION accessor has invalid min/max bounds' };
          }
          if (lo < minB[axis]) minB[axis] = lo;
          if (hi > maxB[axis]) maxB[axis] = hi;
        }
      }
      let elemCount = posAcc.count;
      if (prim.indices !== undefined) {
        const idxAcc = accessors[prim.indices];
        if (!idxAcc || !Number.isInteger(idxAcc.count) || idxAcc.count < 0) {
          return { ok: false, reason: 'GLB mesh primitive has invalid indices accessor' };
        }
        elemCount = idxAcc.count;
      }
      if (mode === 4) triangles += Math.floor(elemCount / 3);
      else if (mode === 5 || mode === 6) triangles += Math.max(0, elemCount - 2);
      else return { ok: false, reason: `unsupported primitive topology mode ${mode}` };
    }
  }

  if (limits.maxTriangles !== undefined && triangles > limits.maxTriangles) {
    return { ok: false, reason: `mesh triangle count ${triangles} exceeds budget ${limits.maxTriangles}` };
  }
  if (limits.maxVertices !== undefined && vertices > limits.maxVertices) {
    return { ok: false, reason: `mesh vertex count ${vertices} exceeds budget ${limits.maxVertices}` };
  }
  const texCount = Math.max(textures.length, images.length);
  if (limits.maxTextures !== undefined && texCount > limits.maxTextures) {
    return { ok: false, reason: `texture count ${texCount} exceeds budget ${limits.maxTextures}` };
  }

  const maxExtent = hasBounds ? Math.max(maxB[0] - minB[0], maxB[1] - minB[1], maxB[2] - minB[2]) : 0;
  if (limits.maxBoundExtent !== undefined && (!hasBounds || maxExtent > limits.maxBoundExtent)) {
    return { ok: false, reason: `mesh bounding-box extent ${maxExtent.toFixed(3)} exceeds limit ${limits.maxBoundExtent}` };
  }

  // Inspect embedded textures inside BIN chunk against maxTextureDim.
  for (const img of images) {
    if (!Number.isInteger(img.bufferView) || !bufferViews[img.bufferView]) {
      return { ok: false, reason: 'GLB embedded image missing valid bufferView' };
    }
    const bv = bufferViews[img.bufferView];
    const start = bv.byteOffset ?? 0;
    const end = start + (bv.byteLength ?? 0);
    if (start < 0 || end > binChunk.length || end <= start) {
      return { ok: false, reason: 'GLB embedded image bufferView out of range' };
    }
    const imgCheck = inspectImage(binChunk.subarray(start, end), {
      maxWidth: limits.maxTextureDim ?? 2048,
      maxHeight: limits.maxTextureDim ?? 2048,
    });
    if (!imgCheck.ok) {
      return { ok: false, reason: `embedded texture failed inspection: ${imgCheck.reason}` };
    }
  }

  return {
    ok: true,
    triangles,
    vertices,
    textures: texCount,
    bounds: hasBounds ? { min: minB, max: maxB, maxExtent: Math.round(maxExtent * 1000) / 1000 } : null,
  };
}
