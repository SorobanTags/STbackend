import { ReferralsService } from './referrals.service';

describe('ReferralsService', () => {
  let service: ReferralsService;
  let referralRepository: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
  };

  beforeEach(() => {
    referralRepository = {
      findOne: jest.fn(),
      create: jest.fn((data) => data),
      save: jest.fn((data) => Promise.resolve({ id: 'referral-1', ...data })),
    };
    service = new ReferralsService(referralRepository as any);
  });

  describe('createReferral', () => {
    it('rejects self-referral when referrer and referee are the same user', async () => {
      await expect(
        service.createReferral({
          referrerUserId: 'user-1',
          refereeUserId: 'user-1',
          deviceFingerprint: 'fp-1',
        }),
      ).rejects.toThrow(/self-referral/i);

      expect(referralRepository.create).not.toHaveBeenCalled();
      expect(referralRepository.save).not.toHaveBeenCalled();
    });

    it('flags a referral as suspicious when the device fingerprint matches an existing referral', async () => {
      referralRepository.findOne.mockResolvedValue({
        id: 'existing-referral',
        referrerUserId: 'user-2',
        refereeUserId: 'user-3',
        deviceFingerprint: 'fp-shared',
        suspicious: false,
      });

      const result = await service.createReferral({
        referrerUserId: 'user-1',
        refereeUserId: 'user-4',
        deviceFingerprint: 'fp-shared',
      });

      expect(referralRepository.findOne).toHaveBeenCalledWith({
        where: { deviceFingerprint: 'fp-shared' },
      });
      expect(referralRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          referrerUserId: 'user-1',
          refereeUserId: 'user-4',
          deviceFingerprint: 'fp-shared',
          suspicious: true,
        }),
      );
      expect(result.suspicious).toBe(true);
    });

    it('creates a normal referral when no duplicate device fingerprint exists', async () => {
      referralRepository.findOne.mockResolvedValue(null);

      const result = await service.createReferral({
        referrerUserId: 'user-1',
        refereeUserId: 'user-2',
        deviceFingerprint: 'fp-unique',
      });

      expect(referralRepository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          referrerUserId: 'user-1',
          refereeUserId: 'user-2',
          deviceFingerprint: 'fp-unique',
          suspicious: false,
        }),
      );
      expect(result.suspicious).toBe(false);
    });
  });
});
