CREATE TYPE "public"."application_status" AS ENUM('Wishlist', 'Applied', 'Interview', 'Offer', 'Rejected');--> statement-breakpoint
CREATE TABLE "applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"company" text NOT NULL,
	"role" text NOT NULL,
	"status" "application_status" DEFAULT 'Applied' NOT NULL,
	"applied_on" date NOT NULL,
	"salary_usd" integer,
	"region" text DEFAULT '' NOT NULL,
	"link" text DEFAULT '' NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "applications_status_applied_on_idx" ON "applications" USING btree ("status","applied_on");