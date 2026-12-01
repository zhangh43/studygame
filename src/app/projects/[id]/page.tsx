import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { db, queryOne } from "@/lib/db";
import { GameStudio, type StudioMessage } from "@/components/GameStudio";
import { getTranslations } from "@/lib/i18n-server";
import { getSiteSettings } from "@/lib/site-settings";

export const dynamic = "force-dynamic";

type Game = {
  id: string;
  title: string;
  status: "draft" | "published";
  publicSlug: string;
  draftRevision: number;
  publishedRevision: number | null;
};

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const [session, t, settings] = await Promise.all([getSession(), getTranslations(), getSiteSettings()]);
  if (!session) redirect("/login");
  const { id } = await params;
  const game = await queryOne<Game>(
    `SELECT id, title, status, public_slug AS "publicSlug", draft_revision AS "draftRevision",
            published_revision AS "publishedRevision"
       FROM games WHERE id = $1 AND tenant_id = $2 AND kind = 'project' AND creator_user_id = $3`,
    [id, session.tenantId, session.userId],
  );
  if (!game) notFound();
  const messages = await db.query<StudioMessage>(
    `SELECT id::text, role, content, created_at::text AS "createdAt"
       FROM messages WHERE game_id = $1 AND tenant_id = $2 ORDER BY id`,
    [id, session.tenantId],
  );

  return (
    <main className="studio-shell">
      <header className="studio-header">
        <div className="studio-title"><Link href={settings.tabs.workshop ? "/dashboard" : "/discover-projects"} aria-label={t(settings.tabs.workshop ? "studio.back" : "nav.discoverProjects")}>←</Link><div><span>{t("project.studio")}</span><h1>{game.title}</h1></div></div>
        <div className="studio-state"><span className={`status ${game.status}`}>{t(game.status === "published" ? "common.published" : "common.draft")}</span></div>
      </header>
      <GameStudio kind="project" game={game} initialMessages={messages.rows} />
    </main>
  );
}
