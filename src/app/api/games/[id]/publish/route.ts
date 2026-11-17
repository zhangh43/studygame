import { NextResponse } from "next/server";
import { getSession, isTrustedMutation } from "@/lib/auth";
import { db, transaction } from "@/lib/db";
import { snapshotPublishedGame } from "@/lib/game-files";

type GameRow = { id: string; kind: "game" | "project"; slug: string; revision: number };

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isTrustedMutation(request)) return NextResponse.json({ error: "Untrusted origin" }, { status: 403 });
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  try {
    // Lock platform metadata in PostgreSQL while checking and publishing.
    // A generation job's foreign key lock cannot pass this FOR UPDATE lock.
    return await transaction(async client => {
      const game = (await client.query<GameRow>(
        `SELECT id, kind, public_slug AS slug, draft_revision AS revision FROM games WHERE id = $1 AND tenant_id = $2 AND (kind = 'game' OR creator_user_id = $3) FOR UPDATE`, [id, session.tenantId, session.userId])).rows[0];
      if (!game) return NextResponse.json({ error: "Project or game not found" }, { status: 404 });
      const running = await client.query("SELECT id FROM generation_jobs WHERE game_id = $1 AND status = 'running'", [id]);
      if (running.rowCount) return NextResponse.json({ error: "Wait for the current generation to finish before publishing." }, { status: 409 });
      const artifact = await snapshotPublishedGame(session.tenantId, id, game.slug, game.revision, game.kind);
      await client.query(
        `INSERT INTO game_versions(tenant_id, game_id, revision, artifact_path, sha256)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (game_id, revision) DO UPDATE SET artifact_path = EXCLUDED.artifact_path, sha256 = EXCLUDED.sha256`,
        [session.tenantId, id, game.revision, artifact.artifactPath, artifact.sha256]);
      await client.query(`UPDATE games SET status = 'published', published_revision = $1, updated_at = now() WHERE id = $2 AND tenant_id = $3`, [game.revision, id, session.tenantId]);
      return NextResponse.json({ ok: true, url: `/${game.kind === "project" ? "project" : "play"}/${game.slug}` });
    });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not publish" }, { status: 422 });
  }
}
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!isTrustedMutation(request)) return NextResponse.json({ error: "Untrusted origin" }, { status: 403 });
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  const result = await db.query(`UPDATE games SET status = 'draft', updated_at = now() WHERE id = $1 AND tenant_id = $2 AND (kind = 'game' OR creator_user_id = $3) RETURNING id`, [id, session.tenantId, session.userId]);
  if (!result.rowCount) return NextResponse.json({ error: "Project or game not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
