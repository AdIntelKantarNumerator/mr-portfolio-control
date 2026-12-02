ALTER TABLE "ce_sf_accounts" ADD COLUMN IF NOT EXISTS "website" text;
--> statement-breakpoint
ALTER TABLE "ce_sf_accounts" ADD COLUMN IF NOT EXISTS "parent_id" text;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ce_sf_ai" ("client_id" text PRIMARY KEY NOT NULL, "sfdc_id" text, "confidence" text, "why" text, "candidates" jsonb DEFAULT '[]'::jsonb NOT NULL, "hash" text NOT NULL, "model" text, "rejected" boolean DEFAULT false NOT NULL, "rejected_by" text, "at" timestamp with time zone DEFAULT now() NOT NULL);
