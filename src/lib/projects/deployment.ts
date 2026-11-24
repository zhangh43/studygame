import { mkdtemp, readFile, stat, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync, backup } from "node:sqlite";
import { db, queryOne } from "@/lib/db";
import { legacyDatabasePath, type ProjectFiles } from "@/lib/projects/files";
import { deployProject, runnerRequest, runnerJson, type Deployment, type ProjectEnvironment } from "@/lib/projects/runner";

export async function importLegacyData(tenantId: string, id: string, environment: ProjectEnvironment) {
  const filename = legacyDatabasePath(tenantId, id);
  if (!await stat(filename).then(info => info.size >= 100).catch(() => false)) return;
  const existing = await runnerJson<Deployment | null>(`/v1/status/${id}/${environment}`);
  if (existing) return;
  const directory = await mkdtemp(path.join(os.tmpdir(), "school-db-backup-"));
  const connection = new DatabaseSync(filename, { readOnly: true });
  try {
    const destination = path.join(directory, "school.sqlite");
    await backup(connection, destination);
    const size = (await stat(destination)).size;
    if (size > 128 * 1024 * 1024) throw new Error("Legacy database exceeds the 128 MB automatic import limit. Arrange an administrator-assisted migration to this project's isolated data volume before publishing. The original database has been preserved.");
    const bytes = await readFile(destination);
    const response = await runnerRequest(`/v1/import/${id}/${environment}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: bytes });
    const value = await response.json(); if (!response.ok) throw new Error(value.error ?? "Could not import the existing school database");
  } finally { connection.close(); await rm(directory, { recursive: true, force: true }); }
}
export async function saveDeployment(id: string, environment: ProjectEnvironment, revision: number, hash: string, status: string, error: string | null = null) {
  await db.query(`INSERT INTO project_deployments(project_id,environment,revision,source_hash,status,error) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT(project_id,environment) DO UPDATE SET revision=EXCLUDED.revision,source_hash=EXCLUDED.source_hash,status=EXCLUDED.status,error=EXCLUDED.error,updated_at=now()`, [id, environment, revision, hash, status, error]);
}
// Callers coordinate activation/finalization with their PostgreSQL transaction.
// Preparation alone never exposes a candidate to public traffic.
export async function prepareProjectDeployment(tenantId: string, id: string, environment: ProjectEnvironment, revision: number, files: ProjectFiles) {
  await importLegacyData(tenantId, id, environment);
  return deployProject(id, environment, revision, files);
}
export async function ownedProject(id: string, userId: string, tenantId: string) {
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))return null;
  return queryOne<{ id: string; tenantId: string; status: string; revision: number; publishedRevision: number | null; slug: string }>(`SELECT id,tenant_id AS "tenantId",status,draft_revision AS revision,published_revision AS "publishedRevision",public_slug AS slug FROM games WHERE id=$1 AND tenant_id=$2 AND creator_user_id=$3 AND kind='project'`, [id,tenantId,userId]);
}
