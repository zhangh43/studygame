import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { verifyTicket, uuid, environment, json } from '../project-runner/protocol.mjs';
import { portRange } from '../project-runner/ports.mjs';
import { ownerCookieName, requestCookies, responseCookies } from './cookies.mjs';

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
export function createGateway(options = {}) {
  const mode = options.mode ?? process.env.PROJECT_ROUTING_MODE ?? 'domain';
  const domain = options.domain ?? process.env.PROJECT_APP_DOMAIN;
  const publicHost = options.publicHost ?? process.env.PROJECT_PUBLIC_HOST;
  const secret = options.previewSecret ?? process.env.PROJECT_PREVIEW_SECRET;
  const token = options.gatewayToken ?? process.env.PROJECT_GATEWAY_TOKEN;
  const runner = new URL(options.runnerUrl ?? process.env.PROJECT_RUNNER_URL ?? 'http://project-runner:8080');
  const platform = new URL(options.appUrl ?? process.env.APP_URL ?? 'http://localhost:3000');
  const secure = (options.scheme ?? process.env.PROJECT_APP_SCHEME ?? 'https') === 'https';
  if (!['domain','ports'].includes(mode) || (mode==='domain' && (!domain || !/^[a-z0-9.-]+(?::[0-9]+)?$/i.test(domain))) || (mode==='ports' && (!publicHost || !/^[a-z0-9.-]+$/i.test(publicHost))) || !secret || secret.length < 24 || !token || token.length < 24) throw new Error('Configure the project routing mode, public host/domain and private gateway secrets');
  const cookieValue = (request, name) => String(request.headers.cookie ?? '').split(';').map(part => part.trim()).find(part => part.startsWith(name + '='))?.slice(name.length + 1);
  async function resolveProject(target) {
    const result = await fetch(new URL(`v1/resolve/${target.id}/${target.env}`,runner), { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
    return result.ok;
  }
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://gateway');
      if(mode==='ports' && options.management === 'true')return json(response,url.pathname==='/healthz'?200:404,url.pathname==='/healthz'?{status:'ok',mode}:{error:'Not found'});
      if (mode==='domain' && url.pathname === '/healthz' && !parseProjectHost(request.headers.host, domain)) return json(response,200,{status:'ok'});
      // This route is only reachable on the private gateway hostname, used by
      // Caddy's on-demand TLS approval check, never by a tenant application host.
      if (mode==='domain' && url.pathname === '/_tls-check' && String(request.headers.host).split(':')[0] === 'project-gateway') {
        const target = parseProjectHost(url.searchParams.get('domain'), domain);
        return json(response, target && await resolveProject(target) ? 200 : 403, {});
      }
      let target;
      if(mode==='ports') {
        const localPort=request.socket.localPort;
        if(request.headers.host!==`${publicHost}:${localPort}`)return json(response,404,{error:'Unknown project address'});
        const result=await fetch(new URL(`v1/route-by-port/${localPort}`,runner),{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(10000)});
        if(result.ok)target=await result.json();
      }else target = parseProjectHost(request.headers.host, domain);
      if (!target) return json(response,404,{error:'Unknown project hostname'});
      const expectedOrigin=`${secure?'https':'http'}://${request.headers.host}`;
      const unsafe=!['GET','HEAD','OPTIONS'].includes(request.method);
      if((request.headers.origin && request.headers.origin!==expectedOrigin) || (unsafe && !request.headers.origin))return json(response,403,{error:'Cross-origin project requests are not allowed'});
      const cookieName=ownerCookieName(target);
      const ticket = url.searchParams.get('__project_ticket');
      if (ticket) {
        if (!verifyTicket(ticket,target.id,target.env,secret)) return json(response,403,{error:'The project access link expired. Open it again from My project.'});
        url.searchParams.delete('__project_ticket');
        response.writeHead(303, { Location:url.pathname + url.search, 'Set-Cookie':`${cookieName}=${ticket}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800${secure?'; Secure':''}`, 'Cache-Control':'no-store', 'Referrer-Policy':'no-referrer' }); response.end(); return;
      }
      const owner = verifyTicket(cookieValue(request,cookieName),target.id,target.env,secret);
      if (target.env === 'preview' && !owner) return json(response,403,{error:'This preview is private. Open it from My project.'});
      const headers = {};
      for (const [name,value] of Object.entries(request.headers)) if (!forbiddenRequest.has(name) && value !== undefined) headers[name]=value;
      headers.cookie = requestCookies(headers.cookie,secret,target,url.pathname);
      headers.host = request.headers.host;
      if(request.headers.authorization)headers['x-project-user-authorization']=Buffer.from(request.headers.authorization).toString('base64url');
      headers.authorization = `Bearer ${token}`;
      headers['x-project-path'] = Buffer.from(request.url).toString('base64url');
      headers['x-project-authenticated-owner'] = owner ? '1' : '0';
      headers['x-forwarded-host'] = request.headers.host;
      headers['x-forwarded-proto'] = secure ? 'https' : 'http';
      const upstream = http.request({ hostname:runner.hostname, port:runner.port || 80, path:`/v1/proxy/${target.id}/${environment(target.env)}`, method:request.method, headers, timeout:65000 }, result => {
        const outgoing={...result.headers};
        delete outgoing['content-security-policy']; delete outgoing['clear-site-data']; delete outgoing['service-worker-allowed'];
        for(const name of Object.keys(outgoing))if(name.startsWith('access-control-'))delete outgoing[name];
        if (outgoing['set-cookie']) outgoing['set-cookie']=responseCookies(outgoing['set-cookie'],secret,target,url.pathname,secure);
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
export async function startGateway(options={}) {
  const mode=options.mode??process.env.PROJECT_ROUTING_MODE??'domain';
  const range=portRange(options.start,options.end), servers=[];
  const listen=async(server,port,host)=>{
    servers.push(server);
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,host,resolve);});
  };
  try {
    if(mode==='ports') {
      const healthPort=Number(options.healthPort??process.env.PORT??3334);
      if(healthPort>=range.start&&healthPort<=range.end)throw new Error('Gateway health port overlaps the project range');
      await listen(createGateway({...options,mode,management:'true'}),healthPort,'127.0.0.1');
      for(let port=range.start;port<=range.end;port++)await listen(createGateway({...options,mode}),port,options.bind??'0.0.0.0');
    } else await listen(createGateway(options),Number(process.env.PORT??8080),'0.0.0.0');
    return {close:()=>Promise.all(servers.map(server=>new Promise(resolve=>server.close(resolve))))};
  }catch(error){for(const server of servers)server.close();throw error;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  startGateway().then(gateway=>{
    process.on('SIGTERM',()=>{gateway.close().then(()=>process.exit(0));});
  }).catch(error=>{console.error(error.message);process.exitCode=1;});
}
