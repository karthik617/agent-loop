ALTER TABLE "world_clock" ADD COLUMN "mood" text DEFAULT 'playful' NOT NULL;--> statement-breakpoint
ALTER TABLE "world_clock" ADD COLUMN "mood_until" integer DEFAULT 0 NOT NULL;