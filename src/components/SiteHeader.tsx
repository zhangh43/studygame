import type { Session } from "@/lib/auth";
import { getSiteSettings } from "@/lib/site-settings";
import { SiteNavigation } from "@/components/SiteNavigation";

export async function SiteHeader({ session }: { session: Session | null }) {
  return <SiteNavigation session={session} settings={await getSiteSettings()} />;
}
