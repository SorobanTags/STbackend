import {
  Injectable,
  BadRequestException,
  UnauthorizedException,
  Logger,
  HttpException,
  HttpStatus,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CacheService } from '../../common/cache/cache.service';
import { SmsService } from '../notifications/sms.service';
import { randomInt } from 'crypto';

export class TooManyRequestsException extends HttpException {
  constructor(message: string = 'Too Many Requests') {
    super(message, HttpStatus.TOO_MANY_REQUESTS);
  }
}
const OTP_EXPIRY_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;
const OTP_RATE_LIMIT_WINDOW_MS = 60_000; // 1 minute
const OTP_RATE_LIMIT_MAX_REQUESTS = 3; // max 3 OTP requests per minute per phone
const OTP_RATE_LIMIT_WINDOW_SECONDS = OTP_RATE_LIMIT_WINDOW_MS / 1000;

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly cache: CacheService,
    private readonly sms: SmsService,
  ) {}

  /**
   * Generate a random 6-digit OTP
   */
  private generateOtp(): string {
    return randomInt(100000, 1000000).toString();
  }

  /**
   * Check rate limiting for OTP requests using the shared cache store.
   * Uses an increment-with-TTL pattern so the counter is shared across
   * instances and expires automatically with the window.
   */
  private async checkRateLimit(phoneNumber: string): Promise<void> {
    const key = `otp:rate-limit:${phoneNumber}`;
    const count = await this.cache.increment(key, OTP_RATE_LIMIT_WINDOW_SECONDS);

    if (count > OTP_RATE_LIMIT_MAX_REQUESTS) {
      throw new TooManyRequestsException(
        `Too many OTP requests. Please try again in ${OTP_RATE_LIMIT_WINDOW_SECONDS} seconds.`,
      );
    }
  }

  /**
   * Send OTP to phone number via Africa's Talking SMS
   */
  async sendOtp(userId: string, phoneNumber: string, countryCode: string): Promise<void> {
    // Rate limit check
    await this.checkRateLimit(phoneNumber);

    // Invalidate any existing unused OTPs for this user and phone
    await this.prisma.phoneOtp.updateMany({
      where: {
        userId,
        phoneNumber,
        isUsed: false,
      },
      data: {
        isUsed: true,
      },
    });

    // Generate new OTP
    const otp = this.generateOtp();
    const expiresAt = new Date(Date.now() + OTP_EXPIRY_MINUTES * 60 * 1000);

    const record = await this.prisma.phoneOtp.create({
      data: {
        userId,
        phoneNumber,
        countryCode,
        otp,
        expiresAt,
      },
    });

    try {
      await this.sms.sendSms({
        userId,
        phoneNumber,
        countryCode,
        templateKey: 'ACCOUNT_VERIFICATION',
        templateData: {
          name: 'Student',
          code: otp,
          minutes: OTP_EXPIRY_MINUTES,
        },
      });

      this.logger.log(`OTP sent successfully to ${phoneNumber}`);
    } catch (error) {
      this.logger.error(`Failed to send OTP to ${phoneNumber}:`, error);
      await this.prisma.phoneOtp.update({
        where: { id: record.id },
        data: { isUsed: true },
      });
      throw new ServiceUnavailableException('Failed to send OTP. Please try again.');
    }
  }

  /**
   * Verify OTP submitted by user
   */
  async verifyOtp(userId: string, phoneNumber: string, otpCode: string): Promise<boolean> {
    // Find the most recent unused OTP for this user and phone
    const otpRecord = await this.prisma.phoneOtp.findFirst({
      where: {
        userId,
        phoneNumber,
        isUsed: false,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    if (!otpRecord) {
      throw new UnauthorizedException('No valid OTP found. Please request a new one.');
    }

    // Check expiry
    if (new Date() > otpRecord.expiresAt) {
      await this.prisma.phoneOtp.update({
        where: { id: otpRecord.id },
        data: { isUsed: true },
      });
      throw new UnauthorizedException('OTP has expired. Please request a new one.');
    }

    // Check attempt count
    if (otpRecord.attemptCount >= OTP_MAX_ATTEMPTS) {
      await this.prisma.phoneOtp.update({
        where: { id: otpRecord.id },
        data: { isUsed: true },
      });
      throw new UnauthorizedException(
        'Maximum verification attempts exceeded. Please request a new OTP.',
      );
    }

    // Verify OTP
    if (otpRecord.otp !== otpCode) {
      // Increment attempt count
      await this.prisma.phoneOtp.update({
        where: { id: otpRecord.id },
        data: {
          attemptCount: otpRecord.attemptCount + 1,
        },
      });

      const remainingAttempts = OTP_MAX_ATTEMPTS - (otpRecord.attemptCount + 1);
      throw new UnauthorizedException(
        `Invalid OTP. ${remainingAttempts} attempts remaining.`,
      );
    }

    // OTP is valid - mark as used and verified
    await this.prisma.phoneOtp.update({
      where: { id: otpRecord.id },
      data: {
        isUsed: true,
        verifiedAt: new Date(),
      },
    });

    // Update user's phone verification status
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        phoneNumber,
        phoneCountryCode: otpRecord.countryCode,
        isPhoneVerified: true,
        phoneVerifiedAt: new Date(),
      },
    });

    this.logger.log(`Phone ${phoneNumber} verified successfully for user ${userId}`);
    return true;
  }

  /**
   * Get phone verification status for a user
   */
  async getVerificationStatus(userId: string): Promise<{
    isPhoneVerified: boolean;
    phoneNumber: string | null;
    phoneVerifiedAt: Date | null;
  }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        isPhoneVerified: true,
        phoneNumber: true,
        phoneVerifiedAt: true,
      },
    });

    if (!user) {
      throw new BadRequestException('User not found');
    }

    return {
      isPhoneVerified: user.isPhoneVerified,
      phoneNumber: user.phoneNumber,
      phoneVerifiedAt: user.phoneVerifiedAt,
    };
  }
}
