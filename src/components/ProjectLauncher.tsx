"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useI18n } from "@/components/I18nProvider";

export function ProjectLauncher() {
  const router = useRouter();
  const { t } = useI18n();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const title = t("project.defaultTitle");
  const fallback = t("dashboard.createError");
  useEffect(() => {
    let active = true;
    async function open() {
      try {
        const response = await fetch("/api/games", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title, kind: "project" }) });
        let result = await response.json();
        // Strict Mode, a second browser tab, or a retried request may already
        // have created this user's single project. Open it instead of failing.
        if (response.status === 409) {
          const existing = await fetch("/api/games?kind=project", { cache: "no-store" });
          const body = await existing.json();
          if (existing.ok && body.games?.[0]?.id) result = body.games[0];
        }
        if (!result.id) throw new Error(result.error || fallback);
        if (active) router.replace(`/projects/${result.id}`);
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : fallback);
      }
    }
    void open();
    return () => { active = false; };
  }, [router, title, fallback, attempt]);
  return <section className="dashboard-content project-theme" aria-live="polite">
    <h1>{t("project.defaultTitle")}</h1>
    {error ? <><p className="form-error" role="alert">{error}</p><button className="primary-button" onClick={() => { setError(""); setAttempt(value => value + 1); }}>{t("project.retry")}</button></> : <p>{t("project.opening")}</p>}
  </section>;
}
