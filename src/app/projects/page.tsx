import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { queryOne } from "@/lib/db";
import { ProjectLauncher } from "@/components/ProjectLauncher";
import { SiteHeader } from "@/components/SiteHeader";

export const dynamic = "force-dynamic";
export default async function ProjectsPage() {
  const session = await getSession();
  if (!session) redirect("/login");
  const existing = await queryOne<{ id: string }>("SELECT id FROM games WHERE tenant_id=$1 AND creator_user_id=$2 AND kind='project'", [session.tenantId, session.userId]);
  if (existing) redirect(`/projects/${existing.id}`);
  return <main className="app-shell"><SiteHeader session={session} /><ProjectLauncher /></main>;
}
