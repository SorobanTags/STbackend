import { Injectable, UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'crypto';

export interface RefreshTokenRecord {
  token: string;
  familyId: string;
  userId: string;
  used: boolean;
  revoked: boolean;
  expiresAt: number;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  familyId: string;
}

@Injectable()
export class AuthService {
  private readonly refreshTokens = new Map<string, RefreshTokenRecord>();
  private readonly families = new Map<string, Set<string>>();

  issueTokenPair(userId: string, familyId: string = randomUUID()): TokenPair {
    const refreshToken = randomUUID();
    const record: RefreshTokenRecord = {
      token: refreshToken,
      familyId,
      userId,
      used: false,
      revoked: false,
      expiresAt: Date.now() + 1000 * 60 * 60 * 24 * 30,
    };

    this.refreshTokens.set(refreshToken, record);
    const family = this.families.get(familyId) ?? new Set<string>();
    family.add(refreshToken);
    this.families.set(familyId, family);

    return {
      accessToken: randomUUID(),
      refreshToken,
      familyId,
    };
  }

  refresh(refreshToken: string): TokenPair {
    const record = this.refreshTokens.get(refreshToken);

    if (!record) {
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (record.revoked) {
      throw new UnauthorizedException('Refresh token has been revoked');
    }

    if (record.expiresAt <= Date.now()) {
      throw new UnauthorizedException('Refresh token has expired');
    }

    if (record.used) {
      this.revokeFamily(record.familyId);
      throw new UnauthorizedException('Refresh token reuse detected');
    }

    record.used = true;
    return this.issueTokenPair(record.userId, record.familyId);
  }

  revokeFamily(familyId: string): void {
    const family = this.families.get(familyId);
    if (!family) {
      return;
    }

    for (const token of family) {
      const record = this.refreshTokens.get(token);
      if (record) {
        record.revoked = true;
      }
    }
  }

  isFamilyRevoked(familyId: string): boolean {
    const family = this.families.get(familyId);
    if (!family || family.size === 0) {
      return false;
    }

    for (const token of family) {
      const record = this.refreshTokens.get(token);
      if (record && !record.revoked) {
        return false;
      }
    }

    return true;
  }
}
