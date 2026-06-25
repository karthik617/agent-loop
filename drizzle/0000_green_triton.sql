CREATE TABLE "tick_event" (
	"seq" bigserial PRIMARY KEY NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"hot_ms" integer DEFAULT 0 NOT NULL,
	"perceive" jsonb NOT NULL,
	"decide" jsonb NOT NULL,
	"act" jsonb NOT NULL,
	"voice" jsonb,
	"eyes" jsonb,
	"hands" jsonb,
	"dreams" jsonb
);
--> statement-breakpoint
CREATE TABLE "world_state" (
	"id" integer PRIMARY KEY NOT NULL,
	"leg_index" integer DEFAULT 0 NOT NULL,
	"progress" real DEFAULT 0 NOT NULL,
	"lat" double precision NOT NULL,
	"lon" double precision NOT NULL,
	"city" text NOT NULL,
	"mood" text DEFAULT 'content' NOT NULL,
	"energy" real DEFAULT 100 NOT NULL,
	"wallet" integer DEFAULT 0 NOT NULL,
	"total_km" real DEFAULT 0 NOT NULL,
	"tick_count" integer DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
