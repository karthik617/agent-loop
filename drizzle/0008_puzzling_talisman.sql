CREATE TABLE "place_photo" (
	"city" text PRIMARY KEY NOT NULL,
	"url" text NOT NULL,
	"credit" text NOT NULL,
	"page_url" text,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
