import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const MAX_SOURCE_BYTES = 12 * 1024 * 1024;
export const MAX_FILES = 240;
export function uuid(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) throw Object.assign(new Error('Invalid project identifier'), { status: 400 });
  return value.toLowerCase();
}
export function environment(value) {
  if (!['preview', 'published'].includes(value)) throw Object.assign(new Error('Invalid environment'), { status: 400 });
  return value;
}
export function safeFile(name) {
  return typeof name === 'string' && name.length <= 180 && /^(frontend|backend|migrations|tests)\/[a-zA-Z0-9_./-]+$/.test(name) && !name.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.')) && /\.(html|css|js|mjs|json|sql|svg|md|txt)$/.test(name) || ['package.json', 'README.md'].includes(name);
}
export function validateFiles(files) {
  if (!files || typeof files !== 'object' || Array.isArray(files) || Object.keys(files).length > MAX_FILES) throw new Error('Invalid source manifest');
  let size = 0;
  for (const [name, value] of Object.entries(files)) {
    if (!safeFile(name) || typeof value !== 'string' || value.includes('\0')) throw new Error(`Unsupported source file: ${name}`);
    size += Buffer.byteLength(name) + Buffer.byteLength(value);
    if (size > MAX_SOURCE_BYTES) throw new Error('Project source exceeds 12 MB');
  }
  if (!files['frontend/index.html'] || !files['backend/server.mjs'] || !files['package.json']) throw new Error('A project needs frontend/index.html, backend/server.mjs and package.json');
  const pkg = JSON.parse(files['package.json']);
  if (pkg.type !== 'module') throw new Error('package.json must use type=module');
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    if (pkg[field] && (typeof pkg[field] !== 'object' || Object.entries(pkg[field]).some(([name, version]) => name !== 'zod' || version !== '4.6.7'))) throw new Error('Use Node built-ins and the preinstalled zod@4.6.7; other packages are not supported');
  }
  if (pkg.scripts?.start !== 'node backend/server.mjs') throw new Error('The start command must be node backend/server.mjs');
  return files;
}
export function sourceHash(files) {
  return createHash('sha256').update(JSON.stringify(Object.entries(files).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))).digest('hex');
}
export function equalSecret(a, b) {
  return typeof a === 'string' && typeof b === 'string' && b.length >= 24 && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
export function signTicket(projectId, env, secret, expiresAt = Date.now() + 30 * 60_000) {
  const body = Buffer.from(JSON.stringify({ projectId: uuid(projectId), environment: environment(env), expiresAt })).toString('base64url');
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}
export function verifyTicket(ticket, projectId, env, secret) {
  if (typeof ticket !== 'string' || ticket.length > 1000 || !secret || secret.length < 24) return false;
  const [body, signature, extra] = ticket.split('.');
  if (!body || !signature || extra) return false;
  const expected = createHmac('sha256', secret).update(body).digest('base64url');
  if (!equalSecret(signature, expected)) return false;
  try {
    const value = JSON.parse(Buffer.from(body, 'base64url').toString());
    return value.projectId === projectId && value.environment === env && Number.isSafeInteger(value.expiresAt) && value.expiresAt > Date.now() && value.expiresAt <= Date.now() + 31 * 60_000;
  } catch { return false; }
}
export async function readBody(request, limit = MAX_SOURCE_BYTES * 2) {
  const chunks = []; let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Request is too large'), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
export function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}
