import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export function cookiePrefix(target) { return `prj_${target.id.replaceAll('-', '')}_${target.env === 'preview' ? 'v' : 'p'}_`; }
export function ownerCookieName(target) { return cookiePrefix(target) + 'owner'; }
function key(secret, target) { return createHash('sha256').update(`${secret}:cookies:${target.id}:${target.env}`).digest(); }
function seal(secret, target, value) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key(secret, target), iv);
  const bytes = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64url');
}
function unseal(secret, target, value) {
  try {
    const bytes = Buffer.from(value, 'base64url');
    const cipher = createDecipheriv('aes-256-gcm', key(secret, target), bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
  } catch { return null; }
}
export function requestCookies(header = '', secret, target, pathname) {
  const prefix = cookiePrefix(target), pairs = [];
  for (const cookie of header.split(';')) {
    const offset = cookie.indexOf('='); if (offset < 0) continue;
    const name = cookie.slice(0, offset).trim();
    if (!name.startsWith(prefix) || name === ownerCookieName(target)) continue;
    const value = unseal(secret, target, cookie.slice(offset + 1).trim());
    if (!value || typeof value.name !== 'string' || typeof value.value !== 'string' || typeof value.path !== 'string') continue;
    const matches = pathname === value.path || pathname.startsWith(value.path.endsWith('/') ? value.path : value.path + '/');
    if (matches && !/[\r\n;=\s]/.test(value.name) && !/[\r\n;]/.test(value.value)) pairs.push(value);
  }
  return pairs.sort((a, b) => b.path.length - a.path.length).map(item => `${item.name}=${item.value}`).join('; ');
}
export function responseCookies(cookies = [], secret, target, pathname, secure) {
  const result = [];
  for (const cookie of cookies) {
    if (typeof cookie !== 'string' || /[\r\n]/.test(cookie)) continue;
    const [pair, ...attributes] = cookie.split(';').map(value => value.trim());
    const offset = pair.indexOf('='); if (offset < 1) continue;
    const name = pair.slice(0, offset), value = pair.slice(offset + 1);
    if (/[\s;]/.test(name) || /^(?:prj_|project_access$|__Host-project_access$|game_studio_session$|__Host-platform_session$)/.test(name)) continue;
    const specified = attributes.find(item => /^path=/i.test(item))?.slice(5);
    const defaultPath = pathname.slice(0, pathname.lastIndexOf('/')) || '/';
    const logicalPath = specified?.startsWith('/') ? specified : defaultPath;
    const external = cookiePrefix(target) + Buffer.from(JSON.stringify([name, logicalPath])).toString('base64url');
    const allowed = attributes.filter(item => /^(?:Max-Age=-?\d+|Expires=.+)$/i.test(item));
    const encoded = seal(secret, target, { name, value, path: logicalPath });
    if (external.length + encoded.length > 3800) continue;
    // Tenant responses cannot write platform/other-project cookies. All browser
    // sessions are HttpOnly and authenticated for this project/environment.
    result.push(`${external}=${encoded}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}${allowed.length ? '; ' + allowed.join('; ') : ''}`);
  }
  return result;
}
