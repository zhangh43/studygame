import { withProjectRuntime } from "@/lib/project-runtime";
import { getSession } from "@/lib/auth";
import { queryOne } from "@/lib/db";
import { gameContentSecurityPolicy, projectContentSecurityPolicy, readDraft } from "@/lib/game-files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return new Response("Unauthorized", { status: 401 });
  const { id } = await context.params;
  const game = await queryOne<{ id: string; kind: "game" | "project" }>(
    "SELECT id, kind FROM games WHERE id = $1 AND tenant_id = $2 AND (kind = 'game' OR creator_user_id = $3)",
    [id, session.tenantId, session.userId],
  );
  if (!game) return new Response("Not found", { status: 404 });
  try {
    const html = await readDraft(session.tenantId, id);
    return new Response(game.kind === "project" ? withProjectRuntime(html) : html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": game.kind === "project" ? projectContentSecurityPolicy : gameContentSecurityPolicy,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
      },
    });
  } catch {
    return new Response("Draft not found", { status: 404 });
  }
}
