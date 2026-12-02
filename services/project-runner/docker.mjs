import http from 'node:http';

export class Docker {
  constructor(socketPath = process.env.DOCKER_SOCKET ?? '/var/run/docker.sock') { this.socketPath = socketPath; }
  request(method, path, body, { raw = false, timeout = 120000 } = {}) {
    const bytes = body === undefined ? undefined : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    return new Promise((resolve, reject) => {
      const request = http.request({ socketPath: this.socketPath, path: '/v1.47' + path, method, headers: bytes ? { 'Content-Type': Buffer.isBuffer(body) ? 'application/x-tar' : 'application/json', 'Content-Length': bytes.length } : {} }, response => {
        response.on('error',reject);
        response.on('aborted',()=>reject(new Error('Docker response was interrupted')));
        const chunks = []; let size = 0;
        response.on('data', chunk => { size += chunk.length; if (size > 160 * 1024 * 1024) { request.destroy(new Error('Docker response too large')); return; } chunks.push(chunk); });
        response.on('end', () => {
          const value = Buffer.concat(chunks);
          if (response.statusCode >= 400) {
            let message = `Docker request failed (${response.statusCode})`;
            try { message += ': ' + JSON.parse(value.toString()).message; } catch {}
            reject(Object.assign(new Error(message), { dockerStatus: response.statusCode })); return;
          }
          if (raw) resolve(value);
          else { try { resolve(value.length ? JSON.parse(value.toString()) : null); } catch { reject(new Error('Invalid Docker response')); } }
        });
      });
      request.setTimeout(timeout, () => request.destroy(new Error('Docker operation timed out')));
      request.on('error', reject); request.end(bytes);
    });
  }
  inspect(id) { return this.request('GET', `/containers/${encodeURIComponent(id)}/json`); }
  async remove(id) { await this.request('DELETE', `/containers/${encodeURIComponent(id)}?force=true`).catch(error => { if (error.dockerStatus !== 404) throw error; }); }
}
export function dockerOutput(buffer) {
  const chunks = [];
  for (let offset = 0; offset + 8 <= buffer.length;) {
    const size = buffer.readUInt32BE(offset + 4);
    if (offset + 8 + size > buffer.length) break;
    chunks.push(buffer.subarray(offset + 8, offset + 8 + size)); offset += 8 + size;
  }
  return Buffer.concat(chunks).toString('utf8');
}
export function restrictedHostConfig({ memory = 256 * 1024 * 1024, network = 'none', mounts = [] } = {}) {
  return { ReadonlyRootfs: true, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges:true'], Memory: memory, MemorySwap: memory, NanoCpus: 1_000_000_000, PidsLimit: 64, NetworkMode: network, Mounts: mounts, Tmpfs: { '/tmp': 'rw,noexec,nosuid,size=32m,mode=1777' }, Ulimits: [{ Name: 'nofile', Soft: 1024, Hard: 1024 }], LogConfig: { Type: 'json-file', Config: { 'max-size': '2m', 'max-file': '2' } } };
}

Docker.prototype.logs = function(id, onLine) {
  let request;
  const done = new Promise((resolve, reject) => {
    request = http.get({ socketPath: this.socketPath, path: `/v1.47/containers/${id}/logs?follow=true&stdout=true&stderr=true` }, response => {
      if (response.statusCode !== 200) { response.resume(); reject(new Error('Could not read coding-container logs')); return; }
      let frames = Buffer.alloc(0), text = '';
      response.on('data', chunk => {
        frames = Buffer.concat([frames, chunk]);
        while (frames.length >= 8) {
          const length = frames.readUInt32BE(4);
          if (length > 4 * 1024 * 1024) { request.destroy(new Error('Coding event is too large')); return; }
          if (frames.length < 8 + length) break;
          text += frames.subarray(8, 8 + length).toString(); frames = frames.subarray(8 + length);
          const lines = text.split('\n'); text = lines.pop() ?? '';
          for (const line of lines) { try { onLine(JSON.parse(line)); } catch {} }
        }
      });
      response.on('end', resolve); response.on('error', reject);
    });
    request.on('error', reject);
  });
  return { done, cancel: () => request?.destroy() };
};
