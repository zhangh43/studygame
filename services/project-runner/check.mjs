import { readdir, readFile, stat, mkdir, open, chown, copyFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
const mode = process.argv[2] ?? 'check';
if (mode === 'prepare-source' || mode === 'prepare-agent') {
  async function ownSource(directory) { await chown(directory,1000,1000); for(const item of await readdir(directory,{withFileTypes:true})){const file=path.join(directory,item.name);if(item.isSymbolicLink())throw new Error('Source links are not allowed');if(item.isDirectory())await ownSource(file);else await chown(file,1000,1000);} }
  await ownSource('/app');
  if (mode === 'prepare-agent') {
    await mkdir('/home/node/.codex', { recursive: true }); await chown('/home/node/.codex', 1000, 1000);
    if (process.env.CODEX_CONFIG_BASE64) {
      const { writeFile } = await import('node:fs/promises');
      await writeFile('/home/node/.codex/config.toml', Buffer.from(process.env.CODEX_CONFIG_BASE64, 'base64')); await chown('/home/node/.codex/config.toml', 1000, 1000);
    }
  }
} else if (mode === 'init-data') {
  await mkdir('/data', { recursive: true }); await chown('/data', 1000, 1000);
  const file = await open('/data/app.sqlite', 'a'); await file.close(); await chown('/data/app.sqlite', 1000, 1000);
} else if (mode === 'clone-data' || mode === 'restore-data') {
  const { lstat, cp, rm } = await import('node:fs/promises');
  const source = '/source-data';
  if (mode === 'restore-data') for (const name of await readdir('/data')) await rm(path.join('/data', name), { recursive: true, force: true });
  await mkdir('/data', { recursive: true }); await chown('/data', 1000, 1000);
  for (const name of await readdir(source)) {
    if (['app.sqlite', 'app.sqlite-wal', 'app.sqlite-shm'].includes(name)) continue;
    await cp(path.join(source, name), path.join('/data', name), { recursive: true, dereference: false, force: true });
  }
  const info = await lstat(source + '/app.sqlite').catch(() => null);
  if (info?.isSymbolicLink()) throw new Error('The project database must be a regular file');
  if (info?.size) {
    const { DatabaseSync, backup } = await import('node:sqlite');
    const db = new DatabaseSync(source + '/app.sqlite', { readOnly: true });
    try { await backup(db, '/data/app.sqlite'); } finally { db.close(); }
    // A snapshot must be self-contained, including when mounted read-only later.
    const checkpoint = new DatabaseSync('/data/app.sqlite');
    checkpoint.exec('PRAGMA journal_mode=DELETE'); checkpoint.close();
  } else { const file = await open('/data/app.sqlite', 'a'); await file.close(); }
  await chown('/data/app.sqlite', 1000, 1000);
  async function own(directory) { for (const item of await readdir(directory, { withFileTypes: true })) { const filename = path.join(directory, item.name); if (item.isSymbolicLink()) continue; await chown(filename, 1000, 1000); if (item.isDirectory()) await own(filename); } }
  await own('/data');
} else if (mode === 'import-data') {
  const marker = '/data/.legacy-import.json';
  const fingerprint = process.env.IMPORT_HASH;
  const previous = await readFile(marker, 'utf8').then(JSON.parse).catch(() => null);
  if (previous?.hash === fingerprint) process.exit(0);
  if (await stat('/data/app.sqlite').then(info => info.size > 0).catch(() => false)) throw new Error('Refusing to replace an existing project database');
  await mkdir('/data', { recursive: true }); await chown('/data', 1000, 1000);
  await copyFile('/incoming/app.sqlite', '/data/app.sqlite'); await chown('/data/app.sqlite', 1000, 1000);
  const { writeFile } = await import('node:fs/promises'); await writeFile(marker, JSON.stringify({ hash: fingerprint })); await chown(marker, 1000, 1000);
} else {
  const files = [];
  async function walk(directory) { for (const item of await readdir(directory, { withFileTypes: true })) { const file = path.join(directory, item.name); if (item.isDirectory()) await walk(file); else if (item.isFile()) files.push(file); else throw new Error('Special files are not allowed'); } }
  await walk('/app');
  JSON.parse(await readFile('/app/package.json', 'utf8'));
  for (const file of files.filter(file => /\.(mjs|js)$/.test(file))) {
    const checked = spawnSync(process.execPath, ['--check', file], { timeout: 10000, encoding: 'utf8' });
    if (checked.status !== 0) throw new Error(checked.stderr || `Syntax check failed: ${file}`);
  }
  const tests = files.filter(file => file.startsWith('/app/tests/') && file.endsWith('.test.mjs'));
  if (tests.length) {
    const checked = spawnSync(process.execPath, ['--test', ...tests], { cwd: '/app', timeout: 25000, encoding: 'utf8', maxBuffer: 1024 * 1024 });
    process.stdout.write(checked.stdout ?? '');
    if (checked.status !== 0) throw new Error(checked.stderr || 'Project tests failed');
  }
  console.log('Source syntax and project tests passed');
}
