#!/usr/bin/env node
/**
 * Reproducibly initializes the isolated `omnirank_test` PostgreSQL database
 * from `scripts/ci-bootstrap-postgres.sql` and all ordered SQL migrations in
 * `supabase/migrations/*.sql`.
 *
 * Uses standard PostgreSQL environment variables:
 *   PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE (defaults to omnirank_test)
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const targetDb = process.env.PGDATABASE || "omnirank_test";
const adminDb = process.env.PGADMINDATABASE || "postgres";
const rootDir = process.cwd();
const bootstrapPath = path.join(rootDir, "scripts", "ci-bootstrap-postgres.sql");
const migrationsDir = path.join(rootDir, "supabase", "migrations");

function runPsql(args, dbName) {
  const env = { ...process.env, PGDATABASE: dbName };
  execFileSync("psql", ["-v", "ON_ERROR_STOP=1", "-X", ...args], {
    stdio: "inherit",
    env,
  });
}

console.log(`[ci-init-test-db] Recreating isolated database '${targetDb}'...`);
runPsql(
  [
    "-c",
    `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${targetDb}' AND pid <> pg_backend_pid();`,
  ],
  adminDb
);
runPsql(["-c", `DROP DATABASE IF EXISTS "${targetDb}";`], adminDb);
runPsql(["-c", `CREATE DATABASE "${targetDb}";`], adminDb);

console.log(`[ci-init-test-db] Applying Supabase-compatible bootstrap SQL...`);
runPsql(["-f", bootstrapPath], targetDb);

const migrationFiles = fs
  .readdirSync(migrationsDir)
  .filter((f) => f.endsWith(".sql"))
  .sort((a, b) => a.localeCompare(b));

if (migrationFiles.length === 0) {
  throw new Error(`No migration SQL files found in ${migrationsDir}`);
}

console.log(`[ci-init-test-db] Applying ${migrationFiles.length} ordered migrations...`);
for (const file of migrationFiles) {
  const fullPath = path.join(migrationsDir, file);
  console.log(`  -> ${file}`);
  runPsql(["-f", fullPath], targetDb);
}

console.log(`[ci-init-test-db] Successfully initialized '${targetDb}' with ${migrationFiles.length} migrations.`);
