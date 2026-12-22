#!/usr/bin/env node
/**
 * Rolls back the most recent applied Prisma migration(s) using the down.sql
 * beside each migration.sql. Dry run by default; pass --yes to execute.
 *
 *   node scripts/migrate-rollback.js [--steps N] [--yes]
 */
const fs = require('fs');
const path = require('path');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'prisma', 'migrations');
// Same advisory lock Prisma Migrate takes, so the two cannot run concurrently.
const PRISMA_LOCK_ID = 72707369;

function parseArgs(argv) {
  const options = { steps: 1, yes: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--yes') options.yes = true;
    else if (argv[i] === '--steps') options.steps = Number(argv[(i += 1)]);
    else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  if (!Number.isSafeInteger(options.steps) || options.steps < 1) {
    throw new Error('--steps must be a positive integer');
  }
  return options;
}

function loadDownSql(name, dir = MIGRATIONS_DIR) {
  const file = path.join(dir, name, 'down.sql');
  if (!fs.existsSync(file)) {
    throw new Error(`${name} has no down.sql; restore a backup or roll forward instead`);
  }
  const sql = fs.readFileSync(file, 'utf8');
  if (/^\s*(BEGIN|COMMIT|ROLLBACK)\b/im.test(sql)) {
    throw new Error(`${name}/down.sql must not manage its own transaction`);
  }
  return sql;
}

async function rollback(client, { steps, yes }, dir = MIGRATIONS_DIR, log = console.log) {
  await client.query('BEGIN');
  try {
    await client.query('SELECT pg_advisory_xact_lock($1)', [PRISMA_LOCK_ID]);
    const { rows } = await client.query(
      `SELECT migration_name, finished_at FROM _prisma_migrations
       WHERE rolled_back_at IS NULL ORDER BY migration_name DESC`,
    );
    const failed = rows.find((row) => !row.finished_at);
    if (failed) {
      throw new Error(`${failed.migration_name} failed midway; use "prisma migrate resolve" first`);
    }
    if (rows.length < steps) throw new Error(`Only ${rows.length} migration(s) applied`);

    // Load everything first so a missing down.sql aborts before any change.
    const plan = rows.slice(0, steps).map(({ migration_name: name }) => ({
      name,
      sql: loadDownSql(name, dir),
    }));
    for (const { name, sql } of plan) {
      log(`${yes ? 'Rolling back' : 'Would roll back'} ${name}`);
      if (!yes) {
        log(sql);
        continue;
      }
      await client.query(sql);
      // `migrate resolve --rolled-back` only accepts failed migrations, so the
      // history row is removed; `migrate deploy` can then re-apply it.
      await client.query('DELETE FROM _prisma_migrations WHERE migration_name = $1', [name]);
    }
    await client.query(yes ? 'COMMIT' : 'ROLLBACK');
    return plan.map(({ name }) => name);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const { Client } = require('pg');
  const url = new URL(process.env.DATABASE_URL);
  const schema = url.searchParams.get('schema') || 'public';
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query("SELECT set_config('search_path', $1, false)", [
      `"${schema.replace(/"/g, '""')}"`,
    ]);
    await rollback(client, options);
    if (!options.yes) console.log('Dry run only. Re-run with --yes to apply.');
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Rollback failed: ${error.message}`);
    process.exit(1);
  });
}

module.exports = { parseArgs, loadDownSql, rollback, MIGRATIONS_DIR };
