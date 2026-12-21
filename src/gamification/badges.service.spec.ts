import { BadgesService } from './badges.service';

describe('BadgesService idempotent awarding', () => {
  let service: BadgesService;
  let badgeAwardRepository: {
    findOne: jest.Mock;
    insert: jest.Mock;
    save: jest.Mock;
  };

  beforeEach(() => {
    badgeAwardRepository = {
      findOne: jest.fn(),
      insert: jest.fn(),
      save: jest.fn(),
    };

    service = new BadgesService(badgeAwardRepository as any);
  });

  it('awards a badge when the user does not have it yet', async () => {
    badgeAwardRepository.findOne.mockResolvedValue(null);
    badgeAwardRepository.insert.mockResolvedValue({ identifiers: [{ id: 1 }] });

    const result = await service.awardBadge('user-1', 'badge-1');

    expect(badgeAwardRepository.findOne).toHaveBeenCalledWith({
      where: { userId: 'user-1', badgeId: 'badge-1' },
    });
    expect(badgeAwardRepository.insert).toHaveBeenCalledWith({
      userId: 'user-1',
      badgeId: 'badge-1',
    });
    expect(result).toEqual({ awarded: true, duplicate: false });
  });

  it('does not create a duplicate when the badge is awarded twice', async () => {
    badgeAwardRepository.findOne
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 1, userId: 'user-1', badgeId: 'badge-1' });
    badgeAwardRepository.insert.mockResolvedValue({ identifiers: [{ id: 1 }] });

    const first = await service.awardBadge('user-1', 'badge-1');
    const second = await service.awardBadge('user-1', 'badge-1');

    expect(first).toEqual({ awarded: true, duplicate: false });
    expect(second).toEqual({ awarded: false, duplicate: true });
    expect(badgeAwardRepository.insert).toHaveBeenCalledTimes(1);
  });

  it('treats a unique constraint violation as an idempotent duplicate on retry', async () => {
    badgeAwardRepository.findOne.mockResolvedValue(null);
    const uniqueViolation = Object.assign(new Error('duplicate key value violates unique constraint'), {
      code: '23505',
    });
    badgeAwardRepository.insert.mockRejectedValue(uniqueViolation);

    const result = await service.awardBadge('user-1', 'badge-1');

    expect(result).toEqual({ awarded: false, duplicate: true });
    expect(badgeAwardRepository.insert).toHaveBeenCalledTimes(1);
  });

  it('rethrows unexpected errors from the repository', async () => {
    badgeAwardRepository.findOne.mockResolvedValue(null);
    badgeAwardRepository.insert.mockRejectedValue(new Error('connection lost'));

    await expect(service.awardBadge('user-1', 'badge-1')).rejects.toThrow('connection lost');
  });
});

describe('BadgesService revokeBadge', () => {
  let service: BadgesService;
  let badgeAwardRepository: {
    findOne: jest.Mock;
    insert: jest.Mock;
    save: jest.Mock;
  };
  let auditLogRepository: {
    insert: jest.Mock;
  };

  beforeEach(() => {
    badgeAwardRepository = {
      findOne: jest.fn(),
      insert: jest.fn(),
      save: jest.fn(),
    };
    auditLogRepository = {
      insert: jest.fn(),
    };

    service = new BadgesService(badgeAwardRepository as any, auditLogRepository as any);
  });

  it('revokes an active badge award and writes an audit entry', async () => {
    const award = { id: 'award-1', userId: 'user-1', badgeId: 'badge-1', revokedAt: null };
    badgeAwardRepository.findOne.mockResolvedValue(award);
    badgeAwardRepository.save.mockResolvedValue({ ...award, revokedAt: new Date() });
    auditLogRepository.insert.mockResolvedValue({ identifiers: [{ id: 1 }] });

    const result = await service.revokeBadge('award-1', 'admin-1');

    expect(badgeAwardRepository.findOne).toHaveBeenCalledWith({ where: { id: 'award-1' } });
    expect(badgeAwardRepository.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'award-1', revokedAt: expect.any(Date) }),
    );
    expect(auditLogRepository.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'badge.revoked',
        actorId: 'admin-1',
        targetId: 'award-1',
      }),
    );
    expect(result).toEqual({ revoked: true, alreadyRevoked: false });
  });

  it('is idempotent when the badge award is already revoked', async () => {
    const award = {
      id: 'award-1',
      userId: 'user-1',
      badgeId: 'badge-1',
      revokedAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    badgeAwardRepository.findOne.mockResolvedValue(award);

    const result = await service.revokeBadge('award-1', 'admin-1');

    expect(result).toEqual({ revoked: false, alreadyRevoked: true });
    expect(badgeAwardRepository.save).not.toHaveBeenCalled();
    expect(auditLogRepository.insert).not.toHaveBeenCalled();
  });

  it('does not write duplicate audit entries on repeated revoke calls', async () => {
    const award = { id: 'award-1', userId: 'user-1', badgeId: 'badge-1', revokedAt: null };
    badgeAwardRepository.findOne
      .mockResolvedValueOnce(award)
      .mockResolvedValueOnce({ ...award, revokedAt: new Date() });
    badgeAwardRepository.save.mockResolvedValue({ ...award, revokedAt: new Date() });
    auditLogRepository.insert.mockResolvedValue({ identifiers: [{ id: 1 }] });

    const first = await service.revokeBadge('award-1', 'admin-1');
    const second = await service.revokeBadge('award-1', 'admin-1');

    expect(first).toEqual({ revoked: true, alreadyRevoked: false });
    expect(second).toEqual({ revoked: false, alreadyRevoked: true });
    expect(auditLogRepository.insert).toHaveBeenCalledTimes(1);
  });
});
