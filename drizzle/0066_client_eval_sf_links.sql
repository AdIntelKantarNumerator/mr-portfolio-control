ALTER TABLE "ce_sf_accounts" ADD COLUMN IF NOT EXISTS "type" text;
--> statement-breakpoint
ALTER TABLE "ce_sf_accounts" ADD COLUMN IF NOT EXISTS "contract_end" date;
--> statement-breakpoint
ALTER TABLE "ce_sf_accounts" ADD COLUMN IF NOT EXISTS "reps" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ce_sf_accounts_name_idx" ON "ce_sf_accounts" (lower("name"));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ce_sf_links" ("client_id" text PRIMARY KEY NOT NULL, "sfdc_id" text NOT NULL, "auto_sfdc_id" text, "by" text, "by_name" text, "at" timestamp with time zone DEFAULT now() NOT NULL);
