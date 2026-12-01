import { cache } from 'react';
import { redirect } from 'next/navigation';
import { NextResponse } from 'next/server';
import { queryOne } from '@/lib/db';
import type { ConfigurableTab, SiteSettings } from './site-settings-types';

// Deduplicate within a server render; do not cache across requests, so an
// administrator's changes take effect without restarting the application.
export const getSiteSettings = cache(async (): Promise<SiteSettings> => {
  const row = await queryOne<{ signupEnabled: boolean; workshop: boolean; leaderboards: boolean; discoverGames: boolean }>(`
    SELECT signup_enabled AS "signupEnabled", workshop_enabled AS workshop,
      leaderboards_enabled AS leaderboards, discover_games_enabled AS "discoverGames"
    FROM site_settings WHERE id = true`);
  if (!row) throw new Error('Site settings are unavailable');
  return { signupEnabled: row.signupEnabled, tabs: { workshop: row.workshop, leaderboards: row.leaderboards, discoverGames: row.discoverGames } };
});

export async function requireTab(tab: ConfigurableTab) {
  if (!(await getSiteSettings()).tabs[tab]) redirect(tab === 'workshop' ? '/projects' : '/discover-projects');
}

// Existing accepted generations continue; closed workshops cannot start new
// game work through an old browser tab. Project requests remain available.
export async function closedWorkshopResponse(kind: string) {
  if (kind === 'game' && !(await getSiteSettings()).tabs.workshop) {
    return NextResponse.json({ error: 'The game workshop is currently closed.', redirectTo: '/projects' }, { status: 403 });
  }
  return null;
}
