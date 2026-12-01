import { getSiteSettings } from "@/lib/site-settings";
import { workspaceHome } from "@/lib/site-settings-types";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthForm } from "@/components/AuthForm";
import { signupEnabled } from "@/lib/admin";
import { getSession } from "@/lib/auth";
import { getTranslations } from "@/lib/i18n-server";

export default async function RegisterPage() {
  const session = await getSession();
  if (session) redirect(session.isAdmin ? "/admin" : workspaceHome((await getSiteSettings()).tabs));
  const t = await getTranslations();
  return (
    <main className="auth-shell">
      <section className="auth-panel">
        <div className="brand-mark">AF</div>
        <p className="eyebrow">Arcade Forge</p>
        <h1>{t("auth.registerTitle")}</h1>
        <p className="muted">{t("auth.registerSubtitle")}</p>
        {await signupEnabled() ? <AuthForm mode="register" /> : <p role="status">New user signup is currently disabled.</p>}
        <p className="auth-switch">{t("auth.alreadyRegistered")} <Link href="/login">{t("auth.signIn")}</Link></p>
      </section>
    </main>
  );
}
