CREATE TABLE "place_affinity" (
	"bot_id" text NOT NULL,
	"city" text NOT NULL,
	"affinity" real DEFAULT 0.5 NOT NULL,
	"visit_count" integer DEFAULT 0 NOT NULL,
	"last_visit_tick" integer DEFAULT 0 NOT NULL,
	"memory" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "place_affinity_bot_id_city_pk" PRIMARY KEY("bot_id","city")
);
--> statement-breakpoint
ALTER TABLE "world_state" ALTER COLUMN "wallet" SET DATA TYPE real;--> statement-breakpoint
ALTER TABLE "world_clock" ADD COLUMN "last_spawn_tick" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "life_state" text DEFAULT 'TRAVELING' NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "dwell_until_tick" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "current_activity" text;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "pending_decision" jsonb;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "decision_requested_tick" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "daily_cost" real DEFAULT 8 NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "income_per_tick" real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "work_ticks_left" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "current_mode" text DEFAULT 'walk' NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "last_transport" text;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "last_day_billed" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "place_affinity_bot_idx" ON "place_affinity" USING btree ("bot_id");