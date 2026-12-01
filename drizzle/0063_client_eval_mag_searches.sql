-- Client Evaluation (1 December 2026): every Magnifier saved search of an account
-- in the snapshot, with its migration tier and its alerts (Magnifier Saved
-- Searches and Alerts - Migration Analysis). Rewritten on each Magnifier refresh.
-- Tiers 1 and 2 migrate, per owner; an alert running on schedule migrates as an alert.
CREATE TABLE IF NOT EXISTS "ce_mag_searches" (
  "search_id" text PRIMARY KEY NOT NULL,
  "account_id" text NOT NULL,
  "user_id" text NOT NULL,
  "title" text NOT NULL,
  "tier" smallint NOT NULL,
  "why" text NOT NULL,
  "last_activity" date,
  "last_source" text,
  "alerts" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ce_mag_searches_account_idx" ON "ce_mag_searches" ("account_id", "tier");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ce_mag_searches_user_idx" ON "ce_mag_searches" ("user_id");
