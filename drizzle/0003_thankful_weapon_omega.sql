CREATE TABLE "diary" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"day" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "person" (
	"session_id" text PRIMARY KEY NOT NULL,
	"handle" text NOT NULL,
	"bond" text DEFAULT 'newcomer' NOT NULL,
	"deeds" jsonb NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"first_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
