CREATE TABLE "semantic_fact" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"subject" text NOT NULL,
	"text" text NOT NULL,
	"salience" real DEFAULT 0.5 NOT NULL,
	"embedding" vector(768) NOT NULL,
	"source_seq" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "semantic_fact_emb_idx" ON "semantic_fact" USING hnsw ("embedding" vector_cosine_ops);