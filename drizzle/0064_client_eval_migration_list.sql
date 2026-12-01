-- Client Evaluation (1 December 2026): the commercial team's Competitive Intel
-- Migration Account List, one row per Salesforce account, with the inputs the
-- migration rules read and the Client Evaluation accounts it was matched to.
-- Replaced whole by npm run load:migration-list.
CREATE TABLE IF NOT EXISTS "ce_migration_list" (
  "sfdc_id" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "account" jsonb NOT NULL,
  "members" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "how" text,
  "loaded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ce_migration_list_members_idx" ON "ce_migration_list" USING gin ("members");
