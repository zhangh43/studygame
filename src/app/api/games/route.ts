import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession, isTrustedMutation } from "@/lib/auth";
import { db, transaction } from "@/lib/db";
import { createPublicSlug, ensureWorkspace } from "@/lib/game-files";
import { closedWorkshopResponse } from "@/lib/site-settings";

export const runtime = "nodejs";

const createSchema = z.object({ title: z.string().trim().min(1).max(100), kind: z.enum(["game", "project"]).default("game") });

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const kind = new URL(request.url).searchParams.get("kind") === "project" ? "project" : "game";
  const closed = await closedWorkshopResponse(kind); if (closed) return closed;
  const result = await db.query(
    `SELECT g.id, g.title, g.status, g.public_slug AS "publicSlug", g.draft_revision AS "draftRevision",
            g.published_revision AS "publishedRevision", g.updated_at::text AS "updatedAt",
            count(gs.user_id)::int AS "starCount"
       FROM games g LEFT JOIN game_stars gs ON gs.game_id = g.id
      WHERE g.tenant_id = $1 AND g.kind = $2 AND ($2 = 'game' OR g.creator_user_id = $3) GROUP BY g.id ORDER BY g.updated_at DESC`,
    [session.tenantId, kind, session.userId],
  );
  return NextResponse.json({ games: result.rows });
}

export async function POST(request: Request) {
  if (!isTrustedMutation(request)) return NextResponse.json({ error: "Untrusted origin" }, { status: 403 });
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Game title is required." }, { status: 400 });
  const closed = await closedWorkshopResponse(parsed.data.kind); if (closed) return closed;

  try {
    const result = await transaction(async client => {
      const created = await client.query<{ id: string }>(
        `INSERT INTO games(tenant_id, creator_user_id, title, public_slug, kind)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [session.tenantId, session.userId, parsed.data.title, createPublicSlug(parsed.data.title), parsed.data.kind]);
      await ensureWorkspace(session.tenantId, created.rows[0].id, parsed.data.kind);
      return created.rows[0];
    });
    return NextResponse.json({ id: result.id }, { status: 201 });
  } catch (error) {
    if (parsed.data.kind === "project" && (error as { code?: string; constraint?: string }).code === "23505" && (error as { constraint?: string }).constraint === "one_project_per_creator") {
      return NextResponse.json({ error: "You already have a project. Open your existing project to continue." }, { status: 409 });
    }
    throw error;
  }
}
