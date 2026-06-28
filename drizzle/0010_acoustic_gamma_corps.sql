CREATE TABLE "bot" (
	"slug" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"archetype" text NOT NULL,
	"system_prompt" text NOT NULL,
	"traits" jsonb NOT NULL,
	"voice_model" text DEFAULT 'llama3.2:3b' NOT NULL,
	"color" text NOT NULL,
	"icon" text NOT NULL,
	"home_city" text NOT NULL,
	"start_city" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_relationship" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"a" text NOT NULL,
	"b" text NOT NULL,
	"kind" text NOT NULL,
	"bond" real DEFAULT 0.5 NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "encounter_state" (
	"pair" text PRIMARY KEY NOT NULL,
	"city" text NOT NULL,
	"last_tick" integer NOT NULL,
	"count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "llm_job" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"bot_id" text DEFAULT 'elango' NOT NULL,
	"seq" integer,
	"priority" integer DEFAULT 0 NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"enqueued_tick" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scenario" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"participants" jsonb NOT NULL,
	"target_city" text,
	"payload" jsonb NOT NULL,
	"opened_tick" integer NOT NULL,
	"deadline_tick" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "world_clock" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"world_tick" integer DEFAULT 0 NOT NULL,
	"last_scenario_tick" integer DEFAULT 0 NOT NULL,
	"scenario_history" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
-- Swap world_state's primary key from the legacy singleton `id` to per-bot `bot_id`.
-- The default Postgres name for the column-level PK created in 0000 is "world_state_pkey".
ALTER TABLE "world_state" DROP CONSTRAINT "world_state_pkey";--> statement-breakpoint
ALTER TABLE "world_state" ALTER COLUMN "id" SET DEFAULT 1;--> statement-breakpoint
ALTER TABLE "tick_event" ADD COLUMN "bot_id" text DEFAULT 'elango' NOT NULL;--> statement-breakpoint
ALTER TABLE "tick_event" ADD COLUMN "participants" jsonb;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "bot_id" text DEFAULT 'elango' NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD CONSTRAINT "world_state_pkey" PRIMARY KEY ("bot_id");--> statement-breakpoint
CREATE INDEX "bot_relationship_a_idx" ON "bot_relationship" USING btree ("a");--> statement-breakpoint
CREATE INDEX "llm_job_drain_idx" ON "llm_job" USING btree ("status","priority","id");--> statement-breakpoint
CREATE INDEX "tick_event_bot_seq_idx" ON "tick_event" USING btree ("bot_id","seq");