import { ShardRouterService, fnv1a32 } from './shard-router.service';
import { parseShardConfigsFromEnv } from './shard-manager.service';

describe('ShardRouterService (#244)', () => {
  let router: ShardRouterService;

  beforeEach(() => {
    router = new ShardRouterService();
  });

  it('produces deterministic FNV-1a 32-bit hashes', () => {
    expect(fnv1a32('user-123')).toBe(fnv1a32('user-123'));
    expect(fnv1a32('user-123')).not.toBe(fnv1a32('user-124'));
  });

  it('routes keys consistently using hash ring strategy', () => {
    router.configure(
      [
        { id: 'shard-0', url: 'postgresql://localhost:5432/st_0' },
        { id: 'shard-1', url: 'postgresql://localhost:5432/st_1' },
        { id: 'shard-2', url: 'postgresql://localhost:5432/st_2' },
      ],
      'hash',
      64,
    );

    const first = router.resolve('student-abc');
    const second = router.resolve('student-abc');
    expect(first.shardId).toBe(second.shardId);
    expect(first.strategy).toBe('hash');
  });

  it('routes keys by explicit range bounds', () => {
    router.configure(
      [
        { id: 'shard-a', url: 'postgresql://localhost/a', range: { min: 'a', max: 'm' } },
        { id: 'shard-b', url: 'postgresql://localhost/b', range: { min: 'm', max: 'z' } },
      ],
      'range',
    );

    expect(router.resolve('course-1').shardId).toBe('shard-a');
    expect(router.resolve('module-9').shardId).toBe('shard-b');
  });

  it('routes pinned tenants to their dedicated shard', () => {
    router.configure(
      [
        { id: 'shard-default', url: 'postgresql://localhost/def' },
        { id: 'shard-enterprise', url: 'postgresql://localhost/ent', tenants: ['org-acme'] },
      ],
      'tenant',
    );

    expect(router.resolve('org-acme').shardId).toBe('shard-enterprise');
  });

  it('throws when no shards are configured or key is empty', () => {
    expect(() => router.resolve('key-1')).toThrow('No database shards configured');
    router.configure([{ id: 'shard-0', url: 'postgresql://localhost/0' }]);
    expect(() => router.resolve('   ')).toThrow('Shard routing key must be a non-empty string');
  });

  it('parses DB_SHARD_URLS environment variable', () => {
    const parsed = parseShardConfigsFromEnv(
      'shard-a=postgresql://host1/db,shard-b=postgresql://host2/db',
    );
    expect(parsed).toEqual([
      { id: 'shard-a', url: 'postgresql://host1/db' },
      { id: 'shard-b', url: 'postgresql://host2/db' },
    ]);
  });
});
