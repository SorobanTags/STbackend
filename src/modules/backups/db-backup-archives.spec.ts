// Issue #198: listing stored database backup archives.
import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import { DbBackupService } from './db-backup.service';

const config = (values: Record<string, string>) => ({ get: (k: string, d?: unknown) => values[k] ?? d }) as any;

describe('DbBackupService.listArchives (#198)', () => {
  const env = {
    BACKUP_ENABLED: 'true',
    DATABASE_URL: 'postgres://u:p@localhost:5432/db',
    BACKUP_S3_BUCKET: 'bucket',
    BACKUP_S3_PREFIX: 'db',
    BACKUP_RETENTION_DAYS: '10',
  };

  it('pages through S3, keeps .dump files and sorts newest first', async () => {
    const send = jest
      .fn()
      .mockResolvedValueOnce({
        Contents: [
          { Key: 'db/a.dump', Size: 10, LastModified: new Date('2026-12-01T00:00:00Z') },
          { Key: 'db/notes.txt', Size: 1, LastModified: new Date('2026-12-05T00:00:00Z') },
        ],
        IsTruncated: true,
        NextContinuationToken: 't1',
      })
      .mockResolvedValueOnce({
        Contents: [{ Key: 'db/b.dump', Size: 20, LastModified: new Date('2026-12-03T00:00:00Z') }],
        IsTruncated: false,
      });
    const service = new DbBackupService(config(env), { send } as any);

    const archives = await service.listArchives();

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0]).toBeInstanceOf(ListObjectsV2Command);
    expect(send.mock.calls[1][0].input.ContinuationToken).toBe('t1');
    expect(archives.map((a) => a.key)).toEqual(['db/b.dump', 'db/a.dump']);
    expect(archives[1].expiresAt).toBe('2026-12-11T00:00:00.000Z');
  });

  it('returns nothing when backups are disabled', async () => {
    const send = jest.fn();
    const service = new DbBackupService(config({ BACKUP_ENABLED: 'false' }), { send } as any);
    await expect(service.listArchives()).resolves.toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});
