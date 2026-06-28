ALTER TABLE "world_state" ADD COLUMN "belief" text;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "belief_day" integer DEFAULT 0 NOT NULL;