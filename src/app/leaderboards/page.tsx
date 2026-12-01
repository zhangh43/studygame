import { requireTab } from "@/lib/site-settings";
import Link from "next/link";
import { getSession } from "@/lib/auth";
import { db } from "@/lib/db";
import { PublishedGameCard, type PublishedGameSummary } from "@/components/PublishedGameCard";
import { SiteHeader } from "@/components/SiteHeader";
import { getTranslations } from "@/lib/i18n-server";

export const dynamic = "force-dynamic";

type CreatorRank = { id: string; name: string; starCount: number; gameCount: number };

export default async function LeaderboardsPage() {
  await requireTab("leaderboards");
  const [session, games, creators, t] = await Promise.all([
    getSession(),
    db.query<PublishedGameSummary>(
      `SELECT g.id, g.title, g.public_slug AS "publicSlug", u.id AS "creatorId",
              u.display_name AS "creatorName", count(DISTINCT gs.user_id)::int AS "starCount",
              count(DISTINCT gc.id)::int AS "commentCount", g.updated_at::text AS "publishedAt"
         FROM games g JOIN users u ON u.id = g.creator_user_id
         LEFT JOIN game_stars gs ON gs.game_id = g.id
         LEFT JOIN game_comments gc ON gc.game_id = g.id
        WHERE g.status = 'published' AND g.kind = 'game'
        GROUP BY g.id, u.id
        ORDER BY count(DISTINCT gs.user_id) DESC, g.updated_at DESC
        LIMIT 12`,
    ),
    db.query<CreatorRank>(
      `SELECT u.id, u.display_name AS name, count(gs.user_id)::int AS "starCount",
              count(DISTINCT g.id)::int AS "gameCount"
         FROM users u JOIN games g ON g.creator_user_id = u.id AND g.status = 'published' AND g.kind = 'game'
         LEFT JOIN game_stars gs ON gs.game_id = g.id
        GROUP BY u.id
        ORDER BY count(gs.user_id) DESC, count(DISTINCT g.id) DESC, u.display_name
        LIMIT 20`,
    ),
    getTranslations(),
  ]);
  return (
    <main className="app-shell">
      <SiteHeader session={session} />
      <section className="community-content">
        <div className="community-hero compact-hero"><p className="eyebrow">{t("leaderboards.eyebrow")}</p><h1>{t("leaderboards.title")}</h1><p>{t("leaderboards.subtitle")}</p></div>
        <div className="leaderboard-layout">
          <section><h2 className="section-title">{t("leaderboards.topGames")}</h2>{games.rows.length ? <div className="ranked-game-grid">{games.rows.map((game, index) => <PublishedGameCard game={game} rank={index + 1} key={game.id} />)}</div> : <p className="muted">{t("leaderboards.noGames")}</p>}</section>
          <aside><h2 className="section-title">{t("leaderboards.topCreators")}</h2><ol className="creator-ranking">{creators.rows.map((creator, index) => <li key={creator.id}><b>{index + 1}</b><div><Link href={`/creators/${creator.id}`}>{creator.name}</Link><span>{t("leaderboards.creatorGames", { count: creator.gameCount, gameWord: t(creator.gameCount === 1 ? "dashboard.game" : "dashboard.games") })}</span></div><strong>★ {creator.starCount}</strong></li>)}</ol></aside>
        </div>
      </section>
    </main>
  );
}
