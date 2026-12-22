import { Test, TestingModule } from '@nestjs/testing';
import { UnauthorizedException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OtpService, TooManyRequestsException } from './otp.service';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CacheService } from '../../common/cache/cache.service';
import { SmsService } from '../notifications/sms.service';

describe('OtpService', () => {
  let service: OtpService;

  const mockPrismaService = {
    phoneOtp: {
      updateMany: jest.fn(),
      create: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
  };

  const mockConfigService = {
    get: jest.fn((key: string, defaultValue?: any) => {
      const config: Record<string, any> = {
        NODE_ENV: 'test',
      };
      return config[key] ?? defaultValue;
    }),
  };

  const mockCacheService = {
    get: jest.fn(),
    set: jest.fn(),
    del: jest.fn(),
    increment: jest.fn(),
  };

  const mockSmsService = {
    sendSms: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mockCacheService.increment.mockReset();
    mockCacheService.get.mockReset();
    mockCacheService.set.mockReset();
    mockCacheService.del.mockReset();
    mockSmsService.sendSms.mockReset();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OtpService,
        { provide: PrismaService, useValue: mockPrismaService },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: CacheService, useValue: mockCacheService },
        { provide: SmsService, useValue: mockSmsService },
      ],
    }).compile();

    service = module.get<OtpService>(OtpService);
  });

  afterEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
  });

  describe('sendOtp', () => {
    it('should invalidate existing OTPs and create a new one', async () => {
      mockCacheService.increment.mockResolvedValue(1);
      mockPrismaService.phoneOtp.updateMany.mockResolvedValue({ count: 1 });
      mockPrismaService.phoneOtp.create.mockResolvedValue({
        id: 'otp-123',
        userId: 'user-123',
        phoneNumber: '+254712345678',
        countryCode: 'KE',
        otp: '123456',
        attemptCount: 0,
        expiresAt: new Date(),
        isUsed: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      mockSmsService.sendSms.mockResolvedValue(undefined);

      await service.sendOtp('user-123', '+254712345678', 'KE');

      expect(mockPrismaService.phoneOtp.updateMany).toHaveBeenCalledWith({
        where: {
          userId: 'user-123',
          phoneNumber: '+254712345678',
          isUsed: false,
        },
        data: {
          isUsed: true,
        },
      });

      expect(mockPrismaService.phoneOtp.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          userId: 'user-123',
          phoneNumber: '+254712345678',
          countryCode: 'KE',
          otp: expect.any(String),
          expiresAt: expect.any(Date),
        }),
      });
    });

    it('should write the rate limit counter with a 60 second TTL', async () => {
      mockCacheService.increment.mockResolvedValue(1);
      mockPrismaService.phoneOtp.updateMany.mockResolvedValue({ count: 0 });
      mockPrismaService.phoneOtp.create.mockResolvedValue({} as any);

      await service.sendOtp('user-123', '+254712345678', 'KE');

      expect(mockCacheService.increment).toHaveBeenCalledWith(
        expect.stringContaining('+254712345678'),
        60,
      );
    });

    it('should throw TooManyRequestsException when cache reports a count of 4', async () => {
      mockCacheService.increment.mockResolvedValue(4);
      mockPrismaService.phoneOtp.updateMany.mockResolvedValue({ count: 0 });
      mockPrismaService.phoneOtp.create.mockResolvedValue({} as any);

      await expect(
        service.sendOtp('user-123', '+254712345678', 'KE'),
      ).rejects.toThrow(TooManyRequestsException);
    });

    it('should enforce rate limiting across calls', async () => {
      mockCacheService.increment
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce(2)
        .mockResolvedValueOnce(3)
        .mockResolvedValueOnce(4);
      mockPrismaService.phoneOtp.updateMany.mockResolvedValue({ count: 0 });
      mockPrismaService.phoneOtp.create.mockResolvedValue({} as any);
      mockSmsService.sendSms.mockResolvedValue(undefined);

      // First 3 requests should succeed
      await service.sendOtp('user-123', '+254712345678', 'KE');
      await service.sendOtp('user-123', '+254712345678', 'KE');
      await service.sendOtp('user-123', '+254712345678', 'KE');

      // Fourth request should be rate limited
      await expect(
        service.sendOtp('user-123', '+254712345678', 'KE'),
      ).rejects.toThrow(TooManyRequestsException);
    });

    it('should not log the OTP when NODE_ENV=production and no SMS client is configured', async () => {
      mockConfigService.get.mockImplementation((key: string, defaultValue?: any) => {
        const config: Record<string, any> = { NODE_ENV: 'production' };
        return config[key] ?? defaultValue;
      });
      mockPrismaService.phoneOtp.updateMany.mockResolvedValue({ count: 0 });
      mockPrismaService.phoneOtp.create.mockResolvedValue({
        id: 'otp-123',
        userId: 'user-123',
        phoneNumber: '+254712345678',
        countryCode: 'KE',
        otp: '123456',
        attemptCount: 0,
        expiresAt: new Date(),
        isUsed: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      mockSmsService.sendSms.mockResolvedValue(undefined);

      const logSpy = jest.spyOn((service as any).logger, 'log').mockImplementation(() => undefined);
      const warnSpy = jest.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);

      await service.sendOtp('user-123', '+254712345678', 'KE');

      const loggedMessages = [
        ...logSpy.mock.calls.map((c) => String(c[0])),
        ...warnSpy.mock.calls.map((c) => String(c[0])),
      ];
      const createdOtp = mockPrismaService.phoneOtp.create.mock.calls[0][0].data.otp;
      expect(loggedMessages.some((m) => m.includes(createdOtp))).toBe(false);
    });

    it('should invalidate the OTP row and throw ServiceUnavailableException when SMS send fails', async () => {
      mockPrismaService.phoneOtp.updateMany.mockResolvedValue({ count: 0 });
      mockPrismaService.phoneOtp.create.mockResolvedValue({
        id: 'otp-123',
        userId: 'user-123',
        phoneNumber: '+254712345678',
        countryCode: 'KE',
        otp: '123456',
        attemptCount: 0,
        expiresAt: new Date(),
        isUsed: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      mockPrismaService.phoneOtp.update.mockResolvedValue({} as any);
      mockSmsService.sendSms.mockRejectedValue(new Error('SMS transport down'));

      await expect(
        service.sendOtp('user-123', '+254712345678', 'KE'),
      ).rejects.toThrow(ServiceUnavailableException);

      expect(mockPrismaService.phoneOtp.update).toHaveBeenCalledWith({
        where: { id: 'otp-123' },
        data: { isUsed: true },
      });
    });

    it('should generate 6-digit numeric OTPs within range', async () => {
      mockPrismaService.phoneOtp.updateMany.mockResolvedValue({ count: 0 });
      mockPrismaService.phoneOtp.create.mockResolvedValue({} as any);

      for (let i = 0; i < 1000; i++) {
        await service.sendOtp('user-123', '+254712345678', 'KE');
      }

      expect(mockPrismaService.phoneOtp.create).toHaveBeenCalledTimes(1000);

      for (const call of mockPrismaService.phoneOtp.create.mock.calls) {
        const otp = call[0].data.otp as string;
        expect(otp).toMatch(/^\d{6}$/);
        const numeric = Number(otp);
        expect(numeric).toBeGreaterThanOrEqual(100000);
        expect(numeric).toBeLessThanOrEqual(999999);
      }
    });

    it('should not use Math.random when generating OTPs', async () => {
      mockPrismaService.phoneOtp.updateMany.mockResolvedValue({ count: 0 });
      mockPrismaService.phoneOtp.create.mockResolvedValue({} as any);

      const randomSpy = jest.spyOn(Math, 'random');

      await service.sendOtp('user-123', '+254712345678', 'KE');

      expect(randomSpy).not.toHaveBeenCalled();
    });
  });

  describe('verifyOtp', () => {
    const mockOtpRecord = {
      id: 'otp-123',
      userId: 'user-123',
      phoneNumber: '+254712345678',
      countryCode: 'KE',
      otp: '123456',
      attemptCount: 0,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000), // 10 minutes from now
      verifiedAt: null,
      isUsed: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    it('should verify valid OTP and update user', async () => {
      mockPrismaService.phoneOtp.findFirst.mockResolvedValue(mockOtpRecord);
      mockPrismaService.phoneOtp.update.mockResolvedValue({} as any);
      mockPrismaService.user.update.mockResolvedValue({} as any);

      const result = await service.verifyOtp('user-123', '+254712345678', '123456');

      expect(result).toBe(true);
      expect(mockPrismaService.phoneOtp.update).toHaveBeenCalledWith({
        where: { id: 'otp-123' },
        data: {
          isUsed: true,
          verifiedAt: expect.any(Date),
        },
      });
      expect(mockPrismaService.user.update).toHaveBeenCalledWith({
        where: { id: 'user-123' },
        data: {
          phoneNumber: '+254712345678',
          phoneCountryCode: 'KE',
          isPhoneVerified: true,
          phoneVerifiedAt: expect.any(Date),
        },
      });
    });

    it('should reject expired OTP', async () => {
      const expiredOtp = {
        ...mockOtpRecord,
        expiresAt: new Date(Date.now() - 1000), // Expired 1 second ago
      };
      mockPrismaService.phoneOtp.findFirst.mockResolvedValue(expiredOtp);
      mockPrismaService.phoneOtp.update.mockResolvedValue({} as any);

      await expect(
        service.verifyOtp('user-123', '+254712345678', '123456'),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('should reject invalid OTP and increment attempt count', async () => {
      mockPrismaService.phoneOtp.findFirst.mockResolvedValue(mockOtpRecord);
      mockPrismaService.phoneOtp.update.mockResolvedValue({} as any);

      await expect(
        service.verifyOtp('user-123', '+254712345678', '999999'),
      ).rejects.toThrow(UnauthorizedException);

      expect(mockPrismaService.phoneOtp.update).toHaveBeenCalledWith({
        where: { id: 'otp-123' },
        data: {
          attemptCount: 1,
        },
      });
    });

    it('should reject OTP after max attempts', async () => {
      const maxAttemptsOtp = {
        ...mockOtpRecord,
        attemptCount: 5,
      };
      mockPrismaService.phoneOtp.findFirst.mockResolvedValue(maxAttemptsOtp);
      mockPrismaService.phoneOtp.update.mockResolvedValue({} as any);

      await expect(
        service.verifyOtp('user-123', '+254712345678', '123456'),
      ).rejects.toThrow(UnauthorizedException);
    });
  });

  describe('getVerificationStatus', () => {
    it('should return user phone verification status', async () => {
      const mockUser = {
        isPhoneVerified: true,
        phoneNumber: '+254712345678',
        phoneVerifiedAt: new Date(),
      };
      mockPrismaService.user.findUnique.mockResolvedValue(mockUser);

      const result = await service.getVerificationStatus('user-123');

      expect(result).toEqual({
        isPhoneVerified: true,
        phoneNumber: '+254712345678',
        phoneVerifiedAt: expect.any(Date),
      });
    });
  });
});
