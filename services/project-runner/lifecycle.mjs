import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { restrictedHostConfig, dockerOutput } from './docker.mjs';
import { uuid, environment, validateFiles, sourceHash } from './protocol.mjs';
import { packTar, unpackSourceTar } from './tar.mjs';
import { availableSubnet } from './network-pool.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export class ProjectLifecycle {
  constructor(docker, options = {}) {
    this.docker = docker;
    this.prefix = options.prefix ?? process.env.PROJECT_RESOURCE_PREFIX ?? 'course';
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(this.prefix)) throw new Error('Invalid resource prefix');
    this.image = options.image ?? process.env.PROJECT_RUNTIME_IMAGE ?? 'course-project-runner:1';
    this.agentImage = options.agentImage ?? process.env.PROJECT_AGENT_IMAGE ?? 'course-project-agent:1';
    this.self = options.self ?? process.env.HOSTNAME;
    this.stateDir = options.stateDir ?? process.env.RUNNER_STATE_DIR ?? '/state';
    this.memory = Number(options.memory ?? process.env.PROJECT_MEMORY_MB ?? 256) * 1024 * 1024;
    this.timeout = Number(options.timeout ?? 45000);
    this.states = {}; this.locks = new Map(); this.persistQueue = Promise.resolve();
  }
  async load() {
    await mkdir(this.stateDir, { recursive: true });
    try { this.states = JSON.parse(await readFile(path.join(this.stateDir, 'registry.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    for(const [key,value]of Object.entries(this.states)){
      const names=this.names(value.projectId,value.environment);
      if(key!==names.key||value.network!==names.network)throw new Error('Registry resource prefix does not match this installation');
      if(value.transition){
        const previous=value.transition.previous;
        const filters=encodeURIComponent(JSON.stringify({label:[`course.managed=${this.prefix}`,`course.project=${value.projectId}`,`course.environment=${value.environment}`]}));
        const containers=await this.docker.request('GET',`/containers/json?all=true&filters=${filters}`);
        for(const container of containers)if(container.Id!==previous.containerId&&['runtime','trial','build'].includes(container.Labels?.['course.role']))await this.docker.remove(container.Id);
        if(value.transition.backupVolume)await this.clone(value.projectId,value.environment,value.transition.backupVolume,previous.dataVolume,true);
        this.states[key]=previous;
        if(previous.enabled){await this.network(value.projectId,value.environment);const info=await this.docker.inspect(previous.containerId);if(!info.State.Running)await this.docker.request('POST',`/containers/${previous.containerId}/start`);await this.health(previous.containerId,names.network);}
        await this.persist();
        if(value.transition.backupVolume)await this.docker.request('DELETE',`/volumes/${value.transition.backupVolume}`).catch(()=>{});
      }
    }
  }
  async persist() {
    this.persistQueue = this.persistQueue.catch(() => {}).then(async () => {
      const temp = path.join(this.stateDir, `registry-${randomUUID()}.tmp`);
      await writeFile(temp, JSON.stringify(this.states), { mode: 0o600 });
      await rename(temp, path.join(this.stateDir, 'registry.json'));
    });
    await this.persistQueue;
  }
  names(id, env) {
    id = uuid(id); env = environment(env);
    const root = `${this.prefix}-${id}-${env}`;
    return { root, data: `${root}-data`, network: `${root}-network`, key: `${id}:${env}` };
  }
  labels(id, env, role) { return { 'course.managed': this.prefix, 'course.project': uuid(id), 'course.environment': env, 'course.role': role }; }
  async locked(key, action) {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(action);
    this.locks.set(key, next);
    try { return await next; } finally { if (this.locks.get(key) === next) this.locks.delete(key); }
  }
  async volume(name, labels) {
    try {
      const existing = await this.docker.request('GET', `/volumes/${name}`);
      if (existing.Labels?.['course.managed'] !== this.prefix || existing.Labels?.['course.project'] !== labels['course.project'] || existing.Labels?.['course.environment'] !== labels['course.environment']) throw new Error('Refusing to use a volume owned by another application');
    } catch (error) {
      if (error.dockerStatus !== 404) throw error;
      await this.docker.request('POST', '/volumes/create', { Name: name, Labels: labels });
    }
    return name;
  }
  async network(id, env) {
    const names = this.names(id, env);
    let network;
    try { network = await this.docker.request('GET', `/networks/${names.network}`); }
    catch (error) { if (error.dockerStatus !== 404) throw error; network = await this.createNetwork(names.network,true,this.labels(id,env,'network')); }
    if (network.Labels && network.Labels['course.managed'] !== this.prefix) throw new Error('Foreign network');
    if (this.self) await this.docker.request('POST', `/networks/${network.Id}/connect`, { Container: this.self }).catch(error => { if (!/already exists|already connected/.test(error.message)) throw error; });
    return names.network;
  }
  async createNetwork(name,internal,labels) {
    return this.locked('network-pool',async()=>{
      for(let attempt=0;attempt<8;attempt++) {
        const pool=process.env.PROJECT_NETWORK_POOL;
        const IPAM=pool?{Config:[{Subnet:availableSubnet(pool,await this.docker.request('GET','/networks'))}]}:undefined;
        try{return await this.docker.request('POST','/networks/create',{Name:name,Internal:internal,CheckDuplicate:true,Labels:labels,...(IPAM?{IPAM}:{})});}
        catch(error){if(!pool||!/overlap/i.test(error.message)||attempt===7)throw error;}
      }
    });
  }
  async helper(id, env, mode, mounts, archive, extra = {}) {
    const created = await this.docker.request('POST', '/containers/create', {
      Image: this.image, User: mode === 'check' ? '1000:1000' : '0:0', WorkingDir: '/app', Cmd: ['node', '/runner/check.mjs', mode], Labels: this.labels(id, env, 'build'), Env: Object.entries({...(mode==='check'?{NODE_ENV:'test',DATA_DIR:'/data',DATABASE_PATH:'/data/app.sqlite'}:{}),...extra}).map(([key, value]) => `${key}=${value}`),
      HostConfig: { ...restrictedHostConfig({ mounts }), ...(mode !== 'check' ? { CapAdd: ['CHOWN','FOWNER','DAC_OVERRIDE'] } : {}), Tmpfs: { '/tmp': 'rw,noexec,nosuid,size=32m,mode=1777', ...(!mounts.some(mount => mount.Target === '/data') ? { '/data': 'rw,nosuid,size=32m,mode=1777' } : {}) } },
    });
    try {
      if (archive) await this.docker.request('PUT', `/containers/${created.Id}/archive?path=${mode === 'import-data' ? '/incoming' : '/app'}`, archive);
      await this.docker.request('POST', `/containers/${created.Id}/start`);
      const waited = await this.docker.request('POST', `/containers/${created.Id}/wait?condition=not-running`, undefined, { timeout: 40000 });
      const logs = dockerOutput(await this.docker.request('GET', `/containers/${created.Id}/logs?stdout=true&stderr=true&tail=100`, undefined, { raw: true }));
      if (waited.StatusCode !== 0) throw new Error(`Project ${mode} failed: ${logs.slice(-6000)}`);
      return logs;
    } finally { await this.docker.remove(created.Id); }
  }
  mount(source, target, readOnly = false) { return { Type: 'volume', Source: source, Target: target, ReadOnly: readOnly }; }
  async initData(id, env) {
    const names = this.names(id, env);
    await this.volume(names.data, this.labels(id, env, 'data'));
    await this.helper(id, env, 'init-data', [this.mount(names.data, '/data')]);
    return names.data;
  }
  async sourceVolume(id, env, files) {
    validateFiles(files);
    const hash = sourceHash(files), name = `${this.names(id, env).root}-src-${hash.slice(0,20)}`;
    await this.volume(name, this.labels(id, env, 'source'));
    // No tenant code executes during extraction. Syntax/tests run with no network,
    // no school data, no platform secrets, and a disposable scratch database.
    await this.helper(id, env, 'prepare-source', [this.mount(name, '/app')], packTar(files));
    const logs = await this.helper(id, env, 'check', [this.mount(name, '/app', true)]);
    return { name, hash, logs };
  }
  async spawnRuntime(id, env, source, data, network, role = 'runtime') {
    return this.docker.request('POST', '/containers/create', {
      Image: this.image, User: '1000:1000', WorkingDir: '/app', Cmd: ['node', 'backend/server.mjs'], Labels: this.labels(id, env, role),
      Env: ['NODE_ENV=production', 'HOST=0.0.0.0', 'PORT=3000', 'DATA_DIR=/data', 'DATABASE_PATH=/data/app.sqlite', `PROJECT_ID=${id}`, `PROJECT_ENVIRONMENT=${env}`],
      HostConfig: { ...restrictedHostConfig({ memory: this.memory, network, mounts: [this.mount(source, '/app', true), this.mount(data, '/data')] }), RestartPolicy: { Name: 'on-failure', MaximumRetryCount: 3 } },
    });
  }
  async address(containerId, network) {
    const info = await this.docker.inspect(containerId);
    const address = info.NetworkSettings?.Networks?.[network]?.IPAddress;
    if (!address || !/^\d{1,3}(\.\d{1,3}){3}$/.test(address)) throw new Error('Project network is unavailable');
    return { info, address };
  }
  async health(containerId, network) {
    const deadline = Date.now() + this.timeout;
    while (Date.now() < deadline) {
      const { info, address } = await this.address(containerId, network);
      if (info.State?.Running) {
        const healthy = await new Promise(resolve => {
          const request = http.get({ hostname: address, port: 3000, path: '/healthz', timeout: 1500 }, response => { response.resume(); resolve(response.statusCode === 200); });
          request.on('error', () => resolve(false)); request.on('timeout', () => { request.destroy(); resolve(false); });
        });
        if (healthy) return;
      } else if (info.State?.Status === 'exited') break;
      await delay(250);
    }
    const logs = dockerOutput(await this.docker.request('GET', `/containers/${containerId}/logs?stdout=true&stderr=true&tail=50`, undefined, { raw: true }));
    throw new Error(`Project did not pass /healthz: ${logs.slice(-5000)}`);
  }
  async clone(id, env, from, to, restore = false) {
    await this.volume(to, this.labels(id, env, 'snapshot'));
    await this.helper(id, env, restore ? 'restore-data' : 'clone-data', [this.mount(from, '/source-data'), this.mount(to, '/data')]);
  }
  async deploy(id, env, revision, files, signal) {
    id = uuid(id); env = environment(env);
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('Invalid revision');
    const names = this.names(id, env);
    return this.locked(names.key, async () => {
      signal?.throwIfAborted();
      let old = this.states[names.key];
      const hash = sourceHash(validateFiles(files));
      if (old?.pending && old.hash === hash) return this.describe(id, env);
      if (old?.pending) { await this.abortState(id, env); old = this.states[names.key]; }
      if (old?.hash === hash && old.enabled) {
        try { await this.ensureState(id, env); return this.describe(id, env); } catch {}
      }
      const source = await this.sourceVolume(id, env, files);
      signal?.throwIfAborted();
      const data = await this.initData(id, env), network = await this.network(id, env);
      const staging = `${names.root}-trial-${randomUUID()}`, rollback = `${names.root}-rollback-${randomUUID()}`;
      let trial, candidate, trialNetwork, stopped = false, backedUp = false, prepared = false;
      try {
        await this.clone(id, env, data, staging);
        trialNetwork = `${names.root}-trial-${randomUUID()}`;
        const trialNet = await this.createNetwork(trialNetwork,true,this.labels(id,env,'trial-network'));
        if(this.self)await this.docker.request('POST', `/networks/${trialNet.Id}/connect`, { Container:this.self });
        trial = await this.spawnRuntime(id, env, source.name, staging, trialNetwork, 'trial');
        await this.docker.request('POST', `/containers/${trial.Id}/start`); await this.health(trial.Id, trialNetwork);
        await this.docker.remove(trial.Id); trial = undefined;
        signal?.throwIfAborted();
        if (old?.containerId) {
          this.states[names.key] = { ...old,enabled:false,transition:{previous:old,backupVolume:null} }; await this.persist();
          await this.docker.request('POST', `/containers/${old.containerId}/stop?t=10`).catch(error => { if (![304,404].includes(error.dockerStatus)) throw error; });
          stopped = true;
        }
        await this.clone(id, env, data, rollback); backedUp = true;
        if(old?.containerId){this.states[names.key].transition.backupVolume=rollback;await this.persist();}
        candidate = await this.spawnRuntime(id, env, source.name, data, network);
        await this.docker.request('POST', `/containers/${candidate.Id}/start`); await this.health(candidate.Id, network);
        signal?.throwIfAborted();
        this.states[names.key] = { projectId: id, environment: env, revision, hash, containerId: candidate.Id, sourceVolume: source.name, dataVolume: data, network, enabled: false, pending: { previous: old ?? null, rollbackVolume: rollback }, updatedAt: new Date().toISOString() };
        await this.persist();
        prepared = true;
        return { ...this.describe(id, env), buildLog: source.logs };
      } catch (error) {
        if (candidate) await this.docker.remove(candidate.Id);
        if (backedUp) await this.clone(id, env, rollback, data, true);
        if (stopped && old?.containerId) { await this.docker.request('POST', `/containers/${old.containerId}/start`).catch(() => {}); await this.health(old.containerId,network).catch(() => {}); }
        if (old) this.states[names.key] = old; else delete this.states[names.key];
        await this.persist(); throw error;
      } finally {
        if (trial) await this.docker.remove(trial.Id);
        if(trialNetwork){if(this.self)await this.docker.request('POST',`/networks/${trialNetwork}/disconnect`,{Container:this.self,Force:true}).catch(()=>{});await this.docker.request('DELETE',`/networks/${trialNetwork}`).catch(()=>{});}
        for (const volume of prepared ? [staging] : [staging, rollback]) await this.docker.request('DELETE', `/volumes/${volume}`).catch(() => {});
      }
    });
  }
  async abortPrepared(id,env,hash,revision) {
    return this.locked(this.names(id,env).key,async()=>{
      const value=this.states[this.names(id,env).key];
      if(value?.pending&&value.hash===hash&&value.revision===revision)await this.abortState(id,env);
    });
  }
  describe(id, env) {
    const value = this.states[this.names(id, env).key];
    return value ? { projectId: value.projectId, environment: value.environment, revision: value.revision, hash: value.hash, enabled: value.enabled, pending: Boolean(value.pending), updatedAt: value.updatedAt } : null;
  }
  async ensure(id, env) {
    return this.locked(this.names(id,env).key,()=>this.ensureState(id,env));
  }
  async ensureState(id, env) {
    const names = this.names(id, env), value = this.states[names.key];
    if (!value?.enabled) throw Object.assign(new Error(value?.transition || value?.pending ? 'Project deployment is being activated' : 'Project is not running or is not published'), { status: value?.transition || value?.pending ? 503 : 404 });
    await this.network(id, env);
    const info = await this.docker.inspect(value.containerId);
    if (info.Config?.Labels?.['course.managed'] !== this.prefix || info.Config.Labels['course.project'] !== id) throw new Error('Container ownership mismatch');
    if (!info.State.Running) { await this.docker.request('POST', `/containers/${value.containerId}/start`); await this.health(value.containerId, names.network); }
    return this.address(value.containerId, names.network);
  }
  async stop(id, env) {
    const names = this.names(id, env);
    return this.locked(names.key, async () => {
      if (this.states[names.key]?.pending) await this.abortState(id, env);
      const value = this.states[names.key];
      if (value) { value.enabled = false; await this.persist(); await this.docker.request('POST', `/containers/${value.containerId}/stop?t=10`).catch(error => { if (![304,404].includes(error.dockerStatus)) throw error; }); }
      return { ok: true };
    });
  }
  async activate(id, env) {
    const names = this.names(id, env);
    return this.locked(names.key, async () => {
      const value = this.states[names.key];
      if (!value) throw new Error('No prepared project deployment');
      await this.network(id, env);
      const info = await this.docker.inspect(value.containerId);
      if (!info.State.Running) await this.docker.request('POST', `/containers/${value.containerId}/start`);
      await this.health(value.containerId, names.network);
      value.armed = true; await this.persist();
      return this.describe(id, env);
    });
  }
  async finalize(id, env) {
    const names = this.names(id, env);
    return this.locked(names.key, async () => {
      const value = this.states[names.key];
      if (!value || !value.armed && !value.enabled) throw new Error('Project deployment is not armed');
      value.enabled = true; delete value.armed;
      const pending = value.pending; delete value.pending; await this.persist();
      if (pending?.previous?.containerId && pending.previous.containerId !== value.containerId) await this.docker.remove(pending.previous.containerId).catch(() => {});
      if (pending?.rollbackVolume) await this.docker.request('DELETE', `/volumes/${pending.rollbackVolume}`).catch(() => {});
      return this.describe(id, env);
    });
  }
  async abortState(id, env) {
    const names = this.names(id, env), value = this.states[names.key];
    if (!value?.pending) return { ok: true };
    const { previous, rollbackVolume } = value.pending;
    await this.docker.remove(value.containerId);
    await this.clone(id, env, rollbackVolume, value.dataVolume, true);
    if (previous) {
      this.states[names.key] = previous;
    } else delete this.states[names.key];
    // Once data has been restored, persist that fact before health checks. A
    // transient network failure must not cause a second restore over new data.
    await this.persist();
    if(previous?.enabled){await this.network(id,env);await this.docker.request('POST',`/containers/${previous.containerId}/start`).catch(error=>{if(error.dockerStatus!==304)throw error;});await this.health(previous.containerId,names.network);}
    await this.docker.request('DELETE', `/volumes/${rollbackVolume}`).catch(() => {});
    return { ok: true };
  }
  async abort(id, env) { return this.locked(this.names(id, env).key, () => this.abortState(id, env)); }
  async importLegacy(id, buffer, env = 'published') {
    id = uuid(id); env = environment(env); const names = this.names(id, env);
    return this.locked(names.key, async () => {
      if (buffer.length < 100 || buffer.subarray(0,16).toString() !== 'SQLite format 3\0') throw new Error('Invalid legacy SQLite database');
      if (this.states[names.key]) return { ok: true, existing: true };
      await this.volume(names.data, this.labels(id, env, 'data'));
      // Docker archive extraction happens before start, when tmpfs is not yet
      // mounted. Use a private disposable volume, keeping the root read-only.
      const incoming = `${names.root}-import-${randomUUID()}`;
      await this.volume(incoming,this.labels(id,env,'import'));
      try { await this.helper(id, env, 'import-data', [this.mount(names.data, '/data'),this.mount(incoming,'/incoming')], packTar({ 'app.sqlite': buffer }), { IMPORT_HASH: createHash('sha256').update(buffer).digest('hex') }); }
      finally { await this.docker.request('DELETE',`/volumes/${incoming}`).catch(()=>{}); }
      return { ok: true };
    });
  }
}

ProjectLifecycle.prototype.generate = async function(id, request, emit, signal) {
  id = uuid(id);
  return this.locked(`${id}:agent`, async () => {
    signal?.throwIfAborted();
    validateFiles(request.files);
    if (typeof request.prompt !== 'string' || request.prompt.length > 60000 || request.sessionId && !/^[a-zA-Z0-9_-]{1,100}$/.test(request.sessionId)) throw new Error('Invalid coding request');
    const source = `${this.prefix}-${id}-agent-${randomUUID()}`, home = `${this.prefix}-${id}-codex`;
    const labels = this.labels(id, 'preview', 'agent');
    await this.volume(source, labels); await this.volume(home, labels);
    let container, logs, config = '', cancellation;
    const cancel=()=>{if(container)cancellation=this.docker.remove(container.Id).catch(()=>{});};
    signal?.addEventListener('abort',cancel,{once:true});
    try {
      config = await readFile('/runner/codex-config.toml', 'utf8').catch(() => '');
      await this.helper(id, 'preview', 'prepare-agent', [this.mount(source, '/app'), this.mount(home, '/home/node/.codex')], packTar({ ...request.files, 'AGENTS.md': request.policy, '.agent-request.json': JSON.stringify({ prompt: request.prompt, sessionId: request.sessionId }) }), { CODEX_CONFIG_BASE64: Buffer.from(config).toString('base64') });
      signal?.throwIfAborted();
      const networkName = `${this.prefix}-${id}-agent-network`;
      try { await this.docker.request('GET', `/networks/${networkName}`); } catch (error) { if (error.dockerStatus !== 404) throw error; await this.createNetwork(networkName,false,labels); }
      const env = ['HOME=/home/node', 'USER=node', 'DATA_DIR=/tmp/project-data', 'DATABASE_PATH=/tmp/project-data/app.sqlite'];
      for (const key of ['OPENAI_API_KEY','AZURE_OPENAI_API_KEY','CODEX_MODEL','CODEX_REASONING_EFFORT']) if (process.env[key]) env.push(`${key}=${process.env[key]}`);
      container = await this.docker.request('POST', '/containers/create', {
        Image: this.agentImage, User: '1000:1000', WorkingDir: '/workspace', Cmd: ['node', '/runner/agent.mjs'], Env: env, Labels: labels,
        HostConfig: restrictedHostConfig({ memory: 1024 * 1024 * 1024, network: networkName, mounts: [this.mount(source, '/workspace'), this.mount(home, '/home/node/.codex')] }),
      });
      signal?.throwIfAborted();
      await this.docker.request('POST', `/containers/${container.Id}/start`);
      logs = this.docker.logs(container.Id, event => {
        if (['session','assistant','activity','files','error'].includes(event.type)) {
          for (const secret of [process.env.OPENAI_API_KEY,process.env.AZURE_OPENAI_API_KEY].filter(Boolean)) event = JSON.parse(JSON.stringify(event).split(secret).join('[REDACTED]'));
          emit(event);
        }
      });
      logs.done.catch(()=>{});
      const waited = await this.docker.request('POST', `/containers/${container.Id}/wait?condition=not-running`, undefined, { timeout: Number(process.env.PROJECT_GENERATION_TIMEOUT_MS ?? 900000) });
      await logs.done;
      signal?.throwIfAborted();
      if (waited.StatusCode !== 0) throw new Error('The project coding container failed');
      const archive = await this.docker.request('GET', `/containers/${container.Id}/archive?path=/workspace`, undefined, { raw: true });
      const files = validateFiles(unpackSourceTar(archive));
      signal?.throwIfAborted();
      for (const secret of [process.env.OPENAI_API_KEY,process.env.AZURE_OPENAI_API_KEY].filter(value => value?.length >= 8)) if (Object.values(files).some(value => value.includes(secret))) throw new Error('Generated source contains a protected credential');
      emit({ type: 'source', files }); emit({ type: 'done' });
    } finally {
      signal?.removeEventListener('abort',cancel);
      await cancellation;
      logs?.cancel(); if (container) await this.docker.remove(container.Id);
      await this.docker.request('DELETE', `/volumes/${source}`).catch(() => {});
    }
  });
};
