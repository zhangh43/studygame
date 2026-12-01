"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { communityHome, type SiteSettings } from "@/lib/site-settings-types";
import type { Session } from "@/lib/auth";
import { LogoutButton } from "@/components/LogoutButton";
import { useI18n } from "@/components/I18nProvider";

export function SiteNavigation({ session, settings }: { session: Session | null; settings: SiteSettings }) {
  const { t } = useI18n();
  const pathname = usePathname();
  return (
    <header className="topbar social-topbar">
      <Link className="site-brand" href={communityHome(settings.tabs)}><span className="brand-mark small">AF</span><strong>Arcade Forge</strong></Link>
      <nav className="main-nav" aria-label={t("nav.main")}>
        {settings.tabs.discoverGames && <Link href="/discover" aria-current={pathname === "/discover" ? "page" : undefined}>{t("nav.discover")}</Link>}
        <Link href="/discover-projects" aria-current={pathname === "/discover-projects" ? "page" : undefined}>{t("nav.discoverProjects")}</Link>
        {settings.tabs.leaderboards && <Link href="/leaderboards" aria-current={pathname === "/leaderboards" ? "page" : undefined}>{t("nav.leaderboards")}</Link>}
        {session?.isAdmin && <><Link href="/admin" aria-current={pathname === "/admin" ? "page" : undefined}>{t("admin.users")}</Link><Link href="/admin/evaluations" aria-current={pathname.startsWith("/admin/evaluations") ? "page" : undefined}>{t("admin.evaluations")}</Link></>}
        {session && <>{settings.tabs.workshop && <Link href="/dashboard" aria-current={pathname === "/dashboard" ? "page" : undefined}>{t("nav.workshop")}</Link>}<Link href="/projects" aria-current={pathname === "/projects" ? "page" : undefined}>{t("nav.projects")}</Link></>}
      </nav>
      <div className="topbar-user">
        {session ? <><span>{session.displayName}</span><LogoutButton /></> : <><Link href="/login">{t("nav.signIn")}</Link>{settings.signupEnabled && <Link className="primary-button compact" href="/register">{t("nav.join")}</Link>}</>}
      </div>
    </header>
  );
}
