// Studio's portable document and ZIP downloads are entirely browser-side.
import {defaults, projectKeys, validateSettings} from './workflow.mjs';

export const SOURCE_MAX = 32 * 1024 * 1024;
const ZIP_MAX = 512 * 1024 * 1024;
const extensions = {'image/png':'png', 'image/jpeg':'jpg', 'image/webp':'webp'};
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function validateSource(file) {
  if (!file || !Object.hasOwn(extensions, file.type))
    throw new Error('Choose a PNG, JPEG or WebP source image.');
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > SOURCE_MAX)
    throw new Error('Choose a nonempty source image up to 32 MiB.');
}

// The upload path also decodes the image before submitting it to ComfyUI.
function imageType(bytes) {
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if ([137,80,78,71,13,10,26,10].every((v,i) => bytes[i] === v)) return 'image/png';
  if (String.fromCharCode(...bytes.subarray(0,4)) === 'RIFF' &&
      String.fromCharCode(...bytes.subarray(8,12)) === 'WEBP') return 'image/webp';
  throw new Error('Expected a PNG, JPEG or WebP image. The file may be missing or damaged.');
}

function requireType(bytes, type) {
  if (imageType(bytes) !== type) throw new Error('The image contents do not match its declared file type.');
}

async function encodeSource(blob) {
  if (typeof FileReader === 'function') {
    return new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onerror = reader.onabort = () => reject(new Error('Unable to read the source image.'));
      reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(',') + 1));
      reader.readAsDataURL(blob);
    });
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  const parts = [];
  // Multiples of three avoid internal padding between base64 chunks.
  for (let i=0; i<bytes.length; i+=24576)
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i+24576))));
  return parts.join('');
}

// Version 2 keeps regular settings and embeds the original bytes in source.
// No URL is resolved while parsing. The caller decides when to upload the returned Blob.
export async function portableProject(project, sourceBlob) {
  if (project?.format !== 'moss-studio-project' || project.settings?.mode !== 'img2img')
    throw new Error('Select image-to-image and choose a source before saving a portable project.');
  validateSettings(project.settings);
  validateSource(sourceBlob);
  requireType(new Uint8Array(await sourceBlob.slice(0,12).arrayBuffer()), sourceBlob.type);
  const source = {type:sourceBlob.type, base64:await encodeSource(sourceBlob)};
  return {...project, version:2, source};
}

function decodeSource(source) {
  const text = source?.base64;
  if (typeof text !== 'string' || text.length > Math.ceil(SOURCE_MAX/3)*4 ||
      text.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text))
    throw new Error('Invalid or oversized embedded image.');
  const size = text.length / 4 * 3 - (text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0);
  validateSource({type:source.type, size});
  let bytes;
  try {
    if (typeof Uint8Array.fromBase64 === 'function') {
      bytes = Uint8Array.fromBase64(text, {lastChunkHandling:'strict'});
    } else {
      bytes = new Uint8Array(size);
      for (let at=0, offset=0; at<text.length; at+=65536) {
        const chars = atob(text.slice(at, at+65536));
        for (let i=0; i<chars.length; i++) bytes[offset++] = chars.charCodeAt(i);
      }
    }
  } catch {
    throw new Error('Invalid base64 data in the embedded image.');
  }
  requireType(bytes, source.type);
  return new Blob([bytes], {type:source.type});
}

export function readProject(data, graph) {
  if (!record(data) || data.format !== 'moss-studio-project' || ![1,2].includes(data.version) ||
      !graph?.id || data.workflow_id !== graph.id || !record(data.settings))
    throw new Error('Choose a version 1 or 2 MOSS Studio project for this workflow.');
  if (data.randomize !== undefined && typeof data.randomize !== 'boolean')
    throw new Error('Invalid random seed preference.');
  const base = defaults(graph);
  for (const key of projectKeys) {
    if (!Object.hasOwn(data.settings, key)) continue;
    const value = data.settings[key];
    if (typeof value !== typeof base[key] || (typeof value === 'number' && !Number.isFinite(value)))
      throw new Error('Invalid project setting: ' + key);
    base[key] = value;
  }
  const settings = validateSettings(base);
  if (data.version === 2 && settings.mode !== 'img2img')
    throw new Error('Portable projects require image-to-image settings.');
  const source = data.version === 2 ? decodeSource(data.source) : null;
  return {settings, randomize:data.randomize ?? false, source};
}

const crcTable = Uint32Array.from({length:256}, (_,i) => {
  let value = i;
  for (let j=0; j<8; j++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});

// Keep only one small binary chunk in JS memory while calculating each checksum.
async function checksum(blob) {
  let crc = 0xffffffff;
  const chunkSize = 1024 * 1024;
  for (let i=0; i<blob.size; i+=chunkSize) {
    const bytes = new Uint8Array(await blob.slice(i, i+chunkSize).arrayBuffer());
    for (let j=0; j<bytes.length; j++) crc = crcTable[(crc ^ bytes[j]) & 255] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function entryName(filename, index, type) {
  // Flat, numbered paths also avoid reserved Windows names and duplicate outputs.
  const leaf = String(filename || '').split(/[\\/]/).pop();
  const stem = leaf.replace(/\.[^.]*$/, '').replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0,96) || 'image';
  const name = String(index+1).padStart(3,'0') + '-' + stem + '.' + extensions[type];
  return new TextEncoder().encode(name);
}

// ZIP32, stored entries. Image files are already compressed. Central records
// point to the same original Blob bytes as the per-file local headers.
export async function batchZip(images, getBlob, onProgress) {
  if (!Array.isArray(images) || !images.length || images.length > 256)
    throw new Error('Select a batch with 1 to 256 images.');
  const parts = [], directory = [];
  let offset = 0, directorySize = 0;
  for (const [i,image] of images.entries()) {
    const blob = await getBlob(image);
    if (!blob?.size) throw new Error('Image ' + (i+1) + ' is empty or missing.');
    if (offset + blob.size > ZIP_MAX)
      throw new Error('Batch exceeds 512 MiB. Download individual images instead.');
    const type = imageType(new Uint8Array(await blob.slice(0,12).arrayBuffer()));
    const name = entryName(image.filename, i, type);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(12, 0x21, true); // 1980-01-01, earliest valid DOS date
    local.setUint32(14, await checksum(blob), true);
    local.setUint32(18, blob.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, name.length, true);
    parts.push(local, name, blob);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    new Uint8Array(central.buffer,6,26).set(new Uint8Array(local.buffer,4,26));
    central.setUint32(42, offset, true);
    directory.push(central, name);
    directorySize += central.byteLength + name.length;
    offset += local.byteLength + name.length + blob.size;
    onProgress?.(i+1, images.length);
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, images.length, true);
  end.setUint16(10, images.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end], {type:'application/zip'});
}
