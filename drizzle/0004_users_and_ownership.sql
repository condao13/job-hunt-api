CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"password_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
DROP INDEX "applications_status_applied_on_idx";--> statement-breakpoint
-- Edited by hand. drizzle-kit generated `ADD COLUMN "user_id" uuid NOT NULL`, which fails on any
-- database that already has applications (it can't invent an owner). Expand → backfill → contract:
-- 1. add the column as nullable;
ALTER TABLE "applications" ADD COLUMN "user_id" uuid;--> statement-breakpoint
-- 2. give rows that existed before login to a placeholder account. Its hash is not a valid argon2
--    hash, so nobody can log in as it. On an empty database (CI, a fresh deploy) nothing is created;
INSERT INTO "users" ("email", "password_hash")
SELECT 'legacy@jobhunt.local', '!' WHERE EXISTS (SELECT 1 FROM "applications");--> statement-breakpoint
UPDATE "applications" SET "user_id" = (SELECT "id" FROM "users" WHERE "email" = 'legacy@jobhunt.local')
WHERE "user_id" IS NULL;--> statement-breakpoint
-- 3. only now make it required.
ALTER TABLE "applications" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "applications_user_applied_on_idx" ON "applications" USING btree ("user_id","applied_on");