ALTER TABLE site_settings
  ADD COLUMN workshop_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN leaderboards_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN discover_games_enabled boolean NOT NULL DEFAULT true;
