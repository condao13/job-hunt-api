-- Added by hand: drizzle-kit does not emit extensions, and gin_trgm_ops comes from pg_trgm.
-- pg_trgm ships with Postgres (contrib) and is allowed on Amazon RDS.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX "applications_company_trgm_idx" ON "applications" USING gin ("company" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "applications_role_trgm_idx" ON "applications" USING gin ("role" gin_trgm_ops);