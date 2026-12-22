import { existsSync, readdirSync } from 'fs';
import { join } from 'path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { parseArgs, loadDownSql, rollback, MIGRATIONS_DIR } = require('../../../scripts/migrate-rollback');

const LATEST = '20261106130000_add_certificate_fraud_hold_and_payout_idempotency';

describe('migrate-rollback', () => {
  const clientWith = (rows: unknown[]) => ({
    query: jest.fn(async (sql: string) => ({ rows: /^SELECT migration_name/.test(sql) ? rows : [] })),
  });
  const statements = (client: ReturnType<typeof clientWith>) =>
    client.query.mock.calls.map(([sql]) => sql);

  it('ships a valid down.sql with every migration from the baseline on', () => {
    const names = readdirSync(MIGRATIONS_DIR).filter(
      (name) => name >= LATEST && existsSync(join(MIGRATIONS_DIR, name, 'migration.sql')),
    );
    expect(names).toContain(LATEST);
    names.forEach((name) => expect(() => loadDownSql(name)).not.toThrow());
  });

  it('applies down.sql and removes history in one transaction', async () => {
    const client = clientWith([{ migration_name: LATEST, finished_at: new Date() }]);
    await rollback(client, { steps: 1, yes: true }, MIGRATIONS_DIR, jest.fn());
    const sql = statements(client);
    expect(sql[0]).toBe('BEGIN');
    expect(sql).toContain(loadDownSql(LATEST));
    expect(sql[sql.length - 2]).toMatch(/^DELETE/);
    expect(sql[sql.length - 1]).toBe('COMMIT');
  });

  it('changes nothing on a dry run', async () => {
    const client = clientWith([{ migration_name: LATEST, finished_at: new Date() }]);
    await rollback(client, { steps: 1, yes: false }, MIGRATIONS_DIR, jest.fn());
    expect(statements(client)).not.toContain(loadDownSql(LATEST));
    expect(statements(client).pop()).toBe('ROLLBACK');
  });

  it('refuses failed or irreversible migrations before changing anything', async () => {
    for (const row of [
      { migration_name: LATEST, finished_at: null },
      { migration_name: '20260901000000_add_wishlist_items', finished_at: new Date() },
    ]) {
      const client = clientWith([row]);
      await expect(rollback(client, { steps: 1, yes: true })).rejects.toThrow();
      expect(statements(client).pop()).toBe('ROLLBACK');
    }
  });

  it('validates arguments', () => {
    expect(parseArgs(['--steps', '2', '--yes'])).toEqual({ steps: 2, yes: true });
    expect(() => parseArgs(['--steps', '0'])).toThrow();
    expect(() => parseArgs(['--force'])).toThrow();
  });
});
