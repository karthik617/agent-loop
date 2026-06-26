CREATE TABLE "leg_geometry" (
	"id" text PRIMARY KEY NOT NULL,
	"from_city" text NOT NULL,
	"to_city" text NOT NULL,
	"polyline" jsonb NOT NULL,
	"km" real NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "from_city" text DEFAULT 'Chennai' NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "to_city" text DEFAULT 'Mahabalipuram' NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "visited" jsonb DEFAULT '[]'::jsonb NOT NULL;