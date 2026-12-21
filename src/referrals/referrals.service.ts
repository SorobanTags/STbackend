import { Injectable, BadRequestException } from '@nestjs/common';

export interface ReferralRecord {
  id: string;
  referrerUserId: string;
  refereeUserId: string;
  referrerDeviceFingerprint?: string;
  refereeDeviceFingerprint?: string;
  suspicious: boolean;
  suspiciousReason?: string;
  createdAt: Date;
}

export interface CreateReferralInput {
  referrerUserId: string;
  refereeUserId: string;
  referrerDeviceFingerprint?: string;
  refereeDeviceFingerprint?: string;
}

@Injectable()
export class ReferralsService {
  private readonly referrals: ReferralRecord[] = [];

  createReferral(input: CreateReferralInput): ReferralRecord {
    const { referrerUserId, refereeUserId, referrerDeviceFingerprint, refereeDeviceFingerprint } = input;

    if (!referrerUserId || !refereeUserId) {
      throw new BadRequestException('Referrer and referee user IDs are required');
    }

    if (referrerUserId === refereeUserId) {
      throw new BadRequestException('Self-referral is not allowed');
    }

    const duplicateDevice =
      !!referrerDeviceFingerprint &&
      !!refereeDeviceFingerprint &&
      referrerDeviceFingerprint === refereeDeviceFingerprint;

    const record: ReferralRecord = {
      id: `ref_${this.referrals.length + 1}`,
      referrerUserId,
      refereeUserId,
      referrerDeviceFingerprint,
      refereeDeviceFingerprint,
      suspicious: duplicateDevice,
      suspiciousReason: duplicateDevice ? 'duplicate_device_fingerprint' : undefined,
      createdAt: new Date(),
    };

    this.referrals.push(record);
    return record;
  }

  getReferrals(): ReferralRecord[] {
    return this.referrals;
  }

  getSuspiciousReferrals(): ReferralRecord[] {
    return this.referrals.filter((r) => r.suspicious);
  }
}
