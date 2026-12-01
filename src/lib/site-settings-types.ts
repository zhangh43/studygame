export const configurableTabs = ['workshop', 'leaderboards', 'discoverGames'] as const;
export type ConfigurableTab = typeof configurableTabs[number];
export type TabSettings = Record<ConfigurableTab, boolean>;
export type SiteSettings = { signupEnabled: boolean; tabs: TabSettings };

export function workspaceHome(tabs: TabSettings) {
  return tabs.workshop ? '/dashboard' : '/projects';
}
export function communityHome(tabs: TabSettings) {
  return tabs.discoverGames ? '/discover' : '/discover-projects';
}
