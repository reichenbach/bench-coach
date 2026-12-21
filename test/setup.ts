import { applyD1Migrations, env } from "cloudflare:test";

// The migrations that run in production, run once here before any test does.
await applyD1Migrations((env as any).DB, (env as any).TEST_MIGRATIONS);
