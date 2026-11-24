// Minimal regular-file-only ustar protocol. No links, devices, or absolute paths.
import { safeFile, MAX_FILES, MAX_SOURCE_BYTES } from './protocol.mjs';
export function packTar(files) {
  const chunks = [];
  for (const [name, content] of Object.entries(files)) {
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const header = Buffer.alloc(512);
    let basename = name, prefix = '';
    if (Buffer.byteLength(name) > 100) { const i = name.lastIndexOf('/'); prefix = name.slice(0, i); basename = name.slice(i + 1); }
    if (Buffer.byteLength(prefix) > 155 || Buffer.byteLength(basename) > 100) throw new Error('Archive path is too long');
    header.write(basename, 0, 100); header.write('0000644\0', 100); header.write('0001750\0', 108); header.write('0001750\0', 116);
    header.write(bytes.length.toString(8).padStart(11, '0') + '\0', 124); header.write('00000000000\0', 136); header.fill(32, 148, 156); header[156] = 48;
    header.write('ustar\0', 257); header.write('00', 263); header.write(prefix, 345, 155);
    const checksum = header.reduce((sum, byte) => sum + byte, 0);
    header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148);
    chunks.push(header, bytes, Buffer.alloc((512 - bytes.length % 512) % 512));
  }
  return Buffer.concat([...chunks, Buffer.alloc(1024)]);
}
export function unpackSourceTar(buffer) {
  const files = Object.create(null); let size = 0;
  const text = (block, start, length) => block.subarray(start, start + length).toString().replace(/\0.*$/s, '');
  for (let offset = 0; offset + 512 <= buffer.length;) {
    const block = buffer.subarray(offset, offset + 512); offset += 512;
    if (block.every(byte => byte === 0)) break;
    const rawName = [text(block, 345, 155), text(block, 0, 100)].filter(Boolean).join('/');
    const name = rawName.replace(/^(?:workspace|app)\//, '').replace(/^\.\//, '');
    const type = String.fromCharCode(block[156] || 48);
    const length = Number.parseInt(text(block, 124, 12).trim(), 8);
    if (!Number.isSafeInteger(length) || length < 0 || offset + length > buffer.length) throw new Error('Invalid archive entry size');
    if (type === '5') { offset += Math.ceil(length / 512) * 512; continue; }
    if (type !== '0') throw new Error(`Links and special archive entries are not allowed: ${rawName}`);
    if (['AGENTS.md', '.agent-request.json'].includes(name)) { offset += Math.ceil(length / 512) * 512; continue; }
    if (!safeFile(name) || Object.hasOwn(files, name)) throw new Error(`Invalid archive path: ${rawName}`);
    size += length;
    if (size > MAX_SOURCE_BYTES || Object.keys(files).length >= MAX_FILES) throw new Error('Source archive is too large');
    files[name] = buffer.subarray(offset, offset + length).toString('utf8');
    offset += Math.ceil(length / 512) * 512;
  }
  return files;
}
