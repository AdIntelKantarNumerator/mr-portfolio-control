CREATE TABLE IF NOT EXISTS "ce_plan_edits" ("id" serial PRIMARY KEY NOT NULL, "client_id" text NOT NULL, "kind" text NOT NULL, "target" text NOT NULL, "value" jsonb NOT NULL, "by" text, "by_name" text, "at" timestamp with time zone DEFAULT now() NOT NULL);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "ce_plan_edits_target_idx" ON "ce_plan_edits" ("client_id", "kind", "target");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ce_plan_reviews" ("id" serial PRIMARY KEY NOT NULL, "client_id" text NOT NULL, "section" text NOT NULL, "status" text NOT NULL, "by" text, "by_name" text, "at" timestamp with time zone DEFAULT now() NOT NULL, "detail" jsonb DEFAULT '{}'::jsonb NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ce_plan_reviews_client_idx" ON "ce_plan_reviews" ("client_id", "section");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ce_sf_accounts" ("sfdc_id" text PRIMARY KEY NOT NULL, "name" text NOT NULL, "owner" text, "csm" text, "segment" text, "ce_segment" text, "line_of_business" text, "arr" double precision, "tier" text, "vx1" text, "vx2" text, "members" jsonb DEFAULT '[]'::jsonb NOT NULL, "how" text, "source" text NOT NULL, "loaded_at" timestamp with time zone DEFAULT now() NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ce_classic_lists" ("list_id" text PRIMARY KEY NOT NULL, "account_id" text NOT NULL, "user_id" text NOT NULL, "name" text NOT NULL, "edited" date, "items" integer NOT NULL, "advertisers" integer NOT NULL, "top" jsonb DEFAULT '[]'::jsonb NOT NULL, "too_broad" boolean DEFAULT false NOT NULL, "loaded_at" timestamp with time zone DEFAULT now() NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ce_classic_lists_user_idx" ON "ce_classic_lists" ("account_id", "user_id");
