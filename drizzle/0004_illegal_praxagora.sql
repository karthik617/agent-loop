ALTER TABLE "tick_event" ADD COLUMN "world" jsonb;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "mood_flag" text;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "mood_until" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "last_beat_tick" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "beat_history" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "quest" jsonb;