import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { Docker } from './docker.mjs';
import { ProjectLifecycle } from './lifecycle.mjs';
import { equalSecret, readBody, json, uuid, environment } from './protocol.mjs';

export async function createRunner(options = {}) {
  const control = options.controlToken ?? process.env.PROJECT_RUNNER_TOKEN;
  const proxy = options.gatewayToken ?? process.env.PROJECT_GATEWAY_TOKEN;
  if (!control || control.length < 24 || !proxy || proxy.length < 24 || control === proxy) throw new Error('Configure distinct PROJECT_RUNNER_TOKEN and PROJECT_GATEWAY_TOKEN (24+ characters)');
  const lifecycle = options.lifecycle ?? new ProjectLifecycle(new Docker()); await lifecycle.load();
  let activeBuilds = 0; const waiters = [];
  const limit = Number(process.env.PROJECT_BUILD_CONCURRENCY ?? 2);
  if (!Number.isInteger(limit) || limit < 1 || limit > 16) throw new Error('PROJECT_BUILD_CONCURRENCY must be 1–16');
  const release = () => { const next = waiters.shift(); if (next) next(release); else activeBuilds--; };
  const acquire = async () => {
    if (activeBuilds < limit) { activeBuilds++; return release; }
    if (waiters.length >= 32) throw Object.assign(new Error('Project build queue is full; retry later'), { status: 429 });
    return new Promise(resolve => waiters.push(resolve));
  };
  const server = http.createServer(async (request, response) => {
    let streaming = false;
    try {
      const url = new URL(request.url, 'http://runner');
      if (url.pathname === '/healthz') return json(response, 200, { status: 'ok' });
      const proxyRoute = url.pathname.match(/^\/v1\/proxy\/([a-f0-9-]+)\/(preview|published)$/);
      const token = request.headers.authorization?.replace(/^Bearer /, '');
      if (proxyRoute) {
        if (!equalSecret(token, proxy)) return json(response, 401, { error: 'Unauthorized' });
        const id = uuid(proxyRoute[1]), env = environment(proxyRoute[2]);
        const original = Buffer.from(String(request.headers['x-project-path'] ?? ''), 'base64url').toString();
        if (!original.startsWith('/') || original.startsWith('//') || /[\r\n\\]/.test(original) || original.length > 16000) return json(response, 400, { error: 'Invalid request path' });
        const { address } = await lifecycle.ensure(id, env);
        const headers = { ...request.headers };
        for (const name of ['authorization','connection','transfer-encoding','x-project-path','x-project-owner','x-project-environment']) delete headers[name];
        // Gateway has authenticated preview/owner tickets; the tenant cannot set these.
        if(typeof request.headers['x-project-user-authorization']==='string')headers.authorization=Buffer.from(request.headers['x-project-user-authorization'],'base64url').toString();
        delete headers['x-project-user-authorization'];
        headers['x-project-owner'] = request.headers['x-project-authenticated-owner'] === '1' ? '1' : '0';
        headers['x-project-environment'] = env; delete headers['x-project-authenticated-owner'];
        let bytes = 0;
        const upstream = http.request({ hostname: address, port: 3000, path: original, method: request.method, headers, timeout: 60000 }, result => {
          response.writeHead(result.statusCode ?? 502, result.headers); result.pipe(response);
        });
        request.on('data', chunk => { bytes += chunk.length; if (bytes > 100 * 1024 * 1024) upstream.destroy(new Error('Request exceeds 100 MB')); });
        upstream.on('timeout', () => upstream.destroy(new Error('Project request timed out')));
        upstream.on('error', () => { if (!response.headersSent) json(response, 502, { error: 'Project backend is unavailable' }); else response.destroy(); });
        request.on('aborted', () => upstream.destroy()); request.pipe(upstream); return;
      }
      const resolveRoute = url.pathname.match(/^\/v1\/resolve\/([a-f0-9-]+)\/(preview|published)$/);
      if (resolveRoute) {
        if (!equalSecret(token, proxy)) return json(response, 401, { error: 'Unauthorized' });
        const result = lifecycle.describe(uuid(resolveRoute[1]), environment(resolveRoute[2]));
        return json(response, result?.enabled ? 200 : 404, result ?? { error: 'Unknown project' });
      }
      if (!equalSecret(token, control)) return json(response, 401, { error: 'Unauthorized' });
      const match = url.pathname.match(/^\/v1\/(deploy|activate|finalize|abort|stop|status|import|generate)\/([a-f0-9-]+)(?:\/(preview|published))?$/);
      if (!match) return json(response, 404, { error: 'Not found' });
      const [, action, rawId, rawEnv] = match, id = uuid(rawId), env = rawEnv ? environment(rawEnv) : undefined;
      if (action === 'status' && request.method === 'GET' && env) return json(response, 200, lifecycle.describe(id, env));
      if (request.method !== 'POST') return json(response, 405, { error: 'Method not allowed' });
      if (action === 'activate' && env) return json(response, 200, await lifecycle.activate(id, env));
      if (action === 'finalize' && env) return json(response, 200, await lifecycle.finalize(id, env));
      if (action === 'abort' && env) return json(response, 200, await lifecycle.abort(id, env));
      if (action === 'stop' && env) return json(response, 200, await lifecycle.stop(id, env));
      if (action === 'import') return json(response, 200, await lifecycle.importLegacy(id, await readBody(request, 128 * 1024 * 1024), env));
      const body = JSON.parse((await readBody(request)).toString());
      const release = await acquire();
      try {
        if (action === 'generate') {
          response.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store' }); streaming = true;
          await lifecycle.generate(id, body, event => { if (!response.destroyed) response.write(JSON.stringify(event) + '\n'); }); response.end(); return;
        }
        if (action === 'deploy' && env) return json(response, 200, await lifecycle.deploy(id, env, body.revision, body.files));
      } finally { release(); }
      return json(response, 400, { error: 'Invalid operation' });
    } catch (error) {
      const message = String(error.message ?? 'Project operation failed').slice(-6000);
      if (streaming) { if (!response.destroyed) response.end(JSON.stringify({ type: 'error', message }) + '\n'); }
      else if (!response.headersSent) json(response, error.status ?? 422, { error: message });
      else response.destroy();
    }
  });
  server.requestTimeout = 20 * 60_000;
  return { server, lifecycle };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { server } = await createRunner(); server.listen(Number(process.env.PORT ?? 8080), '0.0.0.0');
}
