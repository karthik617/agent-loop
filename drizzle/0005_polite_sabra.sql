ALTER TABLE "world_state" ADD COLUMN "pending_energy" real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "pending_ride_km" real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "needs_help" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "world_state" ADD COLUMN "peril" text;