import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { verifyTicket, uuid, environment, json } from '../project-runner/protocol.mjs';

export function parseProjectHost(host, domain) {
  if(typeof host!=='string'||!/^([a-z0-9.-]+)(?::([0-9]{1,5}))?$/i.test(host))return null;
  const port=host.split(':')[1];if(port&&(Number(port)<1||Number(port)>65535))return null;
  const hostname = host.split(':')[0].toLowerCase();
  const suffix = '.' + domain.split(':')[0].toLowerCase();
  if (!hostname.endsWith(suffix)) return null;
  const prefix = hostname.slice(0,-suffix.length);
  const match = prefix.match(/^(preview|p)-([0-9a-f]{32})$/);
  if (!match) return null;
  const raw = match[2];
  try { return { id: uuid(`${raw.slice(0,8)}-${raw.slice(8,12)}-${raw.slice(12,16)}-${raw.slice(16,20)}-${raw.slice(20)}`), env: match[1] === 'p' ? 'published' : 'preview', hostname }; } catch { return null; }
}
const forbiddenRequest = new Set(['authorization','connection','transfer-encoding','x-project-path','x-project-owner','x-project-authenticated-owner','x-project-environment','x-forwarded-host','x-forwarded-proto','x-project-user-authorization']);
function cleanCookies(cookie = '') { return cookie.split(';').map(value => value.trim()).filter(value => value && !/^(?:__Host-project_access|__Host-platform_session|game_studio_session)=/.test(value)).join('; '); }
export function createGateway(options = {}) {
  const domain = options.domain ?? process.env.PROJECT_APP_DOMAIN;
  const secret = options.previewSecret ?? process.env.PROJECT_PREVIEW_SECRET;
  const token = options.gatewayToken ?? process.env.PROJECT_GATEWAY_TOKEN;
  const runner = new URL(options.runnerUrl ?? process.env.PROJECT_RUNNER_URL ?? 'http://project-runner:8080');
  const platform = new URL(options.appUrl ?? process.env.APP_URL ?? 'http://localhost:3000');
  const secure = (options.scheme ?? process.env.PROJECT_APP_SCHEME ?? 'https') === 'https';
  if (!domain || !/^[a-z0-9.-]+(?::[0-9]+)?$/i.test(domain) || !secret || secret.length < 24 || !token || token.length < 24) throw new Error('Configure PROJECT_APP_DOMAIN, PROJECT_PREVIEW_SECRET and PROJECT_GATEWAY_TOKEN');
  const cookieName = secure ? '__Host-project_access' : 'project_access';
  const cookieValue = request => String(request.headers.cookie ?? '').split(';').map(part => part.trim()).find(part => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  async function resolveProject(target) {
    const result = await fetch(`${runner}/v1/resolve/${target.id}/${target.env}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    return result.ok;
  }
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://gateway');
      if (url.pathname === '/healthz' && !parseProjectHost(request.headers.host, domain)) return json(response,200,{status:'ok'});
      // This route is only reachable on the private gateway hostname, used by
      // Caddy's on-demand TLS approval check, never by a tenant application host.
      if (url.pathname === '/_tls-check' && String(request.headers.host).split(':')[0] === 'project-gateway') {
        const target = parseProjectHost(url.searchParams.get('domain'), domain);
        return json(response, target && await resolveProject(target) ? 200 : 403, {});
      }
      const target = parseProjectHost(request.headers.host, domain);
      if (!target) return json(response,404,{error:'Unknown project hostname'});
      const ticket = url.searchParams.get('__project_ticket');
      if (ticket) {
        if (!verifyTicket(ticket,target.id,target.env,secret)) return json(response,403,{error:'The project access link expired. Open it again from My project.'});
        url.searchParams.delete('__project_ticket');
        response.writeHead(303, { Location:url.pathname + url.search, 'Set-Cookie':`${cookieName}=${ticket}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800${secure?'; Secure':''}`, 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer' }); response.end(); return;
      }
      const owner = verifyTicket(cookieValue(request),target.id,target.env,secret);
      if (target.env === 'preview' && !owner) return json(response,403,{error:'This preview is private. Open it from My project.'});
      const headers = {};
      for (const [name,value] of Object.entries(request.headers)) if (!forbiddenRequest.has(name) && value !== undefined) headers[name]=value;
      headers.cookie = cleanCookies(headers.cookie).split(';').filter(value=>!value.trim().startsWith('project_access=')).join(';');
      headers.host = request.headers.host;
      if(request.headers.authorization)headers['x-project-user-authorization']=Buffer.from(request.headers.authorization).toString('base64url');
      headers.authorization = `Bearer ${token}`;
      headers['x-project-path'] = Buffer.from(request.url).toString('base64url');
      headers['x-project-authenticated-owner'] = owner ? '1' : '0';
      headers['x-forwarded-host'] = request.headers.host;
      headers['x-forwarded-proto'] = secure ? 'https' : 'http';
      const upstream = http.request({ hostname:runner.hostname, port:runner.port || 80, path:`/v1/proxy/${target.id}/${environment(target.env)}`, method:request.method, headers, timeout:65000 }, result => {
        const outgoing={...result.headers};
        delete outgoing['content-security-policy']; delete outgoing['clear-site-data']; delete outgoing['service-worker-allowed']; delete outgoing['access-control-allow-origin'];
        // Child apps cannot set domain cookies that reach the platform or siblings.
        if (outgoing['set-cookie']) outgoing['set-cookie']=outgoing['set-cookie'].filter(value=>!/^(__Host-project_access|project_access)=/.test(value)).map(value=>value.replace(/;\s*Domain=[^;]*/ig,''));
        outgoing['Content-Security-Policy']=`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors ${platform.origin}`;
        outgoing['X-Content-Type-Options']='nosniff'; outgoing['Referrer-Policy']='no-referrer'; outgoing['Permissions-Policy']='camera=(), microphone=(), geolocation=(), payment=(), usb=()';
        outgoing['Cache-Control']='no-store';
        response.writeHead(result.statusCode ?? 502,outgoing); result.pipe(response);
      });
      upstream.on('timeout',()=>upstream.destroy(new Error('Project timed out')));
      upstream.on('error',()=>{if(!response.headersSent)json(response,502,{error:'The project is unavailable. Please retry.'});else response.destroy();});
      request.on('aborted',()=>upstream.destroy()); request.pipe(upstream);
    } catch { if(!response.headersSent)json(response,503,{error:'Project routing is unavailable'});else response.destroy(); }
  });
  server.requestTimeout=120000;
  return server;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)createGateway().listen(Number(process.env.PORT??8080),'0.0.0.0');
