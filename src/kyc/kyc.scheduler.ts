import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { KycService } from './kyc.service';

/**
 * Scheduled job that scans KYC verifications and flags those whose
 * submitted documents have passed their expiry date so users can be
 * prompted to re-verify.
 */
@Injectable()
export class KycScheduler {
  private readonly logger = new Logger(KycScheduler.name);

  constructor(private readonly kycService: KycService) {}

  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async flagExpiredVerifications(): Promise<void> {
    try {
      const flagged = await this.kycService.flagExpiredVerifications(new Date());
      if (flagged > 0) {
        this.logger.log(`Flagged ${flagged} expired KYC verification(s) for re-verification`);
      }
    } catch (error) {
      this.logger.error('Failed to flag expired KYC verifications', error instanceof Error ? error.stack : undefined);
    }
  }
}
