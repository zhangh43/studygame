import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { uuid, environment } from './protocol.mjs';

export function portRange(start = process.env.PROJECT_PORT_START ?? 20000, end = process.env.PROJECT_PORT_END ?? 20199) {
  start = Number(start); end = Number(end);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1024 || end > 65535 || end < start || end - start > 1999) throw new Error('Project port range must contain 1–2000 ports between 1024 and 65535');
  return { start, end };
}

// Reservations survive unpublish/deletion: a browser origin must never be
// reassigned to another project and expose the previous project's Web Storage.
export class PortRegistry {
  constructor(directory, prefix, range = portRange()) {
    this.filename = path.join(directory, 'ports.json'); this.prefix = prefix;
    this.range = range; this.entries = {}; this.queue = Promise.resolve();
  }
  async load() {
    try {
      const saved = JSON.parse(await readFile(this.filename, 'utf8'));
      if (saved.prefix !== this.prefix) throw new Error('Port registry belongs to another installation');
      const used = new Set();
      for (const [key, port] of Object.entries(saved.entries)) {
        const [id, env] = key.split(':');
        if (`${uuid(id)}:${environment(env)}` !== key || !Number.isInteger(port) || port < this.range.start || port > this.range.end || used.has(port)) throw new Error('Invalid existing port reservation; retain or expand the configured range');
        used.add(port);
      }
      this.entries = saved.entries;
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  lookup(port) {
    const entry = Object.entries(this.entries).find(([, value]) => value === Number(port));
    if (!entry) return null;
    const [id, env] = entry[0].split(':'); return { id, env, port: Number(port) };
  }
  async allocate(id, env) {
    const key = `${uuid(id)}:${environment(env)}`;
    const operation = this.queue.catch(() => {}).then(async () => {
      if (this.entries[key]) return { id, env, port: this.entries[key] };
      const used = new Set(Object.values(this.entries));
      let port = this.range.start;
      while (used.has(port) && port <= this.range.end) port++;
      if (port > this.range.end) throw Object.assign(new Error('Project port range is full. Expand PROJECT_PORT_END and restart runner/gateway; existing addresses remain unchanged.'), { status: 409 });
      const entries = { ...this.entries, [key]: port };
      const temporary = this.filename + '.tmp';
      await writeFile(temporary, JSON.stringify({ prefix: this.prefix, entries }), { mode: 0o600 });
      await rename(temporary, this.filename); this.entries = entries;
      return { id, env, port };
    });
    this.queue = operation; return operation;
  }
}
