import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
let connection;
export function database() {
  if (connection) return connection;
  const filename = process.env.DATABASE_PATH ?? path.resolve('data/app.sqlite');
  mkdirSync(path.dirname(filename), { recursive: true });
  connection = new DatabaseSync(filename);
  connection.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
  const directory = fileURLToPath(new URL('../migrations/', import.meta.url));
  const files = (() => { try { return readdirSync(directory).filter(name => /^\d+[-_a-zA-Z0-9]*\.sql$/.test(name)).sort(); } catch (error) { if (error.code === 'ENOENT') return []; throw error; } })();
  if (files.length) {
    connection.exec('CREATE TABLE IF NOT EXISTS schema_migrations(name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const name of files) {
      if (connection.prepare('SELECT 1 FROM schema_migrations WHERE name=?').get(name)) continue;
      connection.exec('BEGIN IMMEDIATE');
      try { connection.exec(readFileSync(path.join(directory,name),'utf8')); connection.prepare('INSERT INTO schema_migrations VALUES (?,?)').run(name,new Date().toISOString()); connection.exec('COMMIT'); }
      catch(error) { connection.exec('ROLLBACK'); throw error; }
    }
  }
  return connection;
}

export function hasMigrations() { try { return readdirSync(fileURLToPath(new URL("../migrations/", import.meta.url))).some(name => /^\d+[-_a-zA-Z0-9]*\.sql$/.test(name)); } catch(error) { if(error.code === "ENOENT") return false; throw error; } }
