CREATE TABLE "poll_vote" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"for_city" text NOT NULL,
	"city" text NOT NULL,
	"session_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "poll" jsonb;