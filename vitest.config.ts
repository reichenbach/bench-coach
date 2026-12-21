/**
 * Tests run inside the real Workers runtime against a real local D1, migrated
 * from the same migration files that run in production. Nothing here is a mock
 * of D1, because a mock of D1 would pass on SQL that D1 rejects.
 */

import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import path from "node:path";

const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        // Test-only values. The real ones live in Cloudflare secrets and in
        // ~/.config/yds/secrets.env, and never come near this repo.
        bindings: {
          OAUTH_SIGNING_KEY: "test-signing-key-not-a-real-secret",
          ADMIN_TOKEN: "test-admin-token-not-a-real-secret",
          PUBLIC_ORIGIN: "http://localhost",
          TEST_MIGRATIONS: migrations,
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/setup.ts"],
  },
});
