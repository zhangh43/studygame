import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { Docker } from './docker.mjs';
import { ProjectLifecycle } from './lifecycle.mjs';
import { equalSecret, readBody, json, uuid, environment } from './protocol.mjs';
import { PortRegistry } from './ports.mjs';
import { WorkQueue } from './work-queue.mjs';

export async function createRunner(options = {}) {
  const control = options.controlToken ?? process.env.PROJECT_RUNNER_TOKEN;
  const proxy = options.gatewayToken ?? process.env.PROJECT_GATEWAY_TOKEN;
  if (!control || control.length < 24 || !proxy || proxy.length < 24 || control === proxy) throw new Error('Configure distinct PROJECT_RUNNER_TOKEN and PROJECT_GATEWAY_TOKEN (24+ characters)');
  const lifecycle = options.lifecycle ?? new ProjectLifecycle(new Docker()); await lifecycle.load();
  const ports = new PortRegistry(lifecycle.stateDir, lifecycle.prefix); await ports.load();
  const generations=new WorkQueue(Number(options.generationConcurrency??process.env.PROJECT_GENERATION_CONCURRENCY??2),'Generation');
  const builds=new WorkQueue(Number(options.buildConcurrency??process.env.PROJECT_BUILD_CONCURRENCY??2),'Build');
  const server = http.createServer(async (request, response) => {
    let streaming = false;
    try {
      const url = new URL(request.url, 'http://runner');
      if (url.pathname === '/healthz') return json(response, 200, { status: 'ok' });
      const proxyRoute = url.pathname.match(/^\/v1\/proxy\/([a-f0-9-]+)\/(preview|published)$/);
      const token = request.headers.authorization?.replace(/^Bearer /, '');
      const portLookup = url.pathname.match(/^\/v1\/route-by-port\/(\d+)$/);
      if (portLookup) {
        if (!equalSecret(token, proxy)) return json(response,401,{error:'Unauthorized'});
        const route=ports.lookup(Number(portLookup[1]));
        return json(response,route?200:404,route??{error:'Unknown project port'});
      }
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
      if(url.pathname==='/v1/queues'&&request.method==='GET')return json(response,200,{generation:generations.snapshot(),build:builds.snapshot()});
      const routeAllocation=url.pathname.match(/^\/v1\/route\/([a-f0-9-]+)\/(preview|published)$/);
      if(routeAllocation && request.method==='GET')return json(response,200,await ports.allocate(uuid(routeAllocation[1]),environment(routeAllocation[2])));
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
      if (action === 'generate') {
        // Flush before waiting for a build slot. Heartbeats cover both the queue
        // and long agent operations, avoiding fetch's headers/body idle timeout.
        const abort=new AbortController();
        const disconnected=()=>{if(!response.writableEnded)abort.abort(new Error('Generation controller disconnected'));};
        const emit=event=>{if(!response.destroyed)response.write(JSON.stringify(event)+'\n');};
        response.on('close',disconnected);
        response.writeHead(200, { 'Content-Type':'application/x-ndjson','Cache-Control':'no-store','Content-Encoding':'identity' });
        response.flushHeaders();streaming=true;
        emit({type:'activity',message:'Waiting for an available coding slot'});
        const heartbeat=setInterval(()=>emit({type:'heartbeat'}),options.heartbeatIntervalMs??15000);
        let releaseSlot;
        try {
          releaseSlot=await generations.acquire(abort.signal,{projectId:id,action});
          emit({type:'activity',message:'Codex is working'});
          await lifecycle.generate(id,body,emit,abort.signal);
          response.end();return;
        } finally {
          clearInterval(heartbeat);response.removeListener('close',disconnected);releaseSlot?.();
        }
      }
      const abort=new AbortController();
      const disconnected=()=>{if(!response.writableEnded)abort.abort(new Error('Deployment controller disconnected'));};
      response.on('close',disconnected);
      let release;
      try {
        const metadata={projectId:id,action,environment:env};
        if(body.waitForSlot===false){
          release=builds.tryAcquire(metadata);
          if(!release)return json(response,429,{error:'Build slots are busy. Preview will retry automatically.',code:'BUILD_BUSY'});
        }else release=await builds.acquire(abort.signal,metadata);
        if (action === 'deploy' && env) {
          const result=await lifecycle.deploy(id, env, body.revision, body.files,abort.signal);
          if(abort.signal.aborted){await lifecycle.abortPrepared(id,env,result.hash,result.revision);abort.signal.throwIfAborted();}
          return json(response,200,result);
        }
      } finally { release?.();response.removeListener('close',disconnected); }
      return json(response, 400, { error: 'Invalid operation' });
    } catch (error) {
      if(response.destroyed)return;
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
  createRunner().then(({server})=>server.listen(Number(process.env.PORT ?? 8080),'0.0.0.0')).catch(error=>{console.error(error);process.exitCode=1;});
}
