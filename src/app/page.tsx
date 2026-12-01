import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { getSiteSettings } from "@/lib/site-settings";
import { communityHome, workspaceHome } from "@/lib/site-settings-types";

export default async function Home() {
  const [session, settings] = await Promise.all([getSession(), getSiteSettings()]);
  redirect(session ? session.isAdmin ? '/admin' : workspaceHome(settings.tabs) : communityHome(settings.tabs));
}
