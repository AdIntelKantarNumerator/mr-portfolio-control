CREATE TABLE IF NOT EXISTS "ce_ent_runs" ("id" serial PRIMARY KEY NOT NULL, "env" text NOT NULL, "client_id" text NOT NULL, "client_name" text NOT NULL, "status" text NOT NULL, "summary" jsonb DEFAULT '{}'::jsonb NOT NULL, "error" text, "by" text, "by_name" text, "at" timestamp with time zone DEFAULT now() NOT NULL, "rolled_back_at" timestamp with time zone, "rolled_back_by" text);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ce_ent_runs_client_idx" ON "ce_ent_runs" ("env", "client_id");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "ce_ent_records" ("id" serial PRIMARY KEY NOT NULL, "run_id" integer NOT NULL, "env" text NOT NULL, "table_name" text NOT NULL, "record_id" text NOT NULL, "reused" boolean DEFAULT false NOT NULL, "label" text, "at" timestamp with time zone DEFAULT now() NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ce_ent_records_run_idx" ON "ce_ent_records" ("run_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "ce_ent_records_table_idx" ON "ce_ent_records" ("env", "table_name", "record_id");
