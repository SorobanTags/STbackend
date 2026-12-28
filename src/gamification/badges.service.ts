import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BadgeAward } from './badge-award.entity';

export interface AwardBadgeInput {
  userId: string;
  badgeId: string;
  awardedAt?: Date;
}

@Injectable()
export class BadgesService {
  constructor(
    @InjectRepository(BadgeAward)
    private readonly badgeAwards: Repository<BadgeAward>,
  ) {}

  /**
   * Award a badge to a user idempotently.
   *
   * A unique constraint on (userId, badgeId) guarantees no duplicates at the
   * database level. If the award already exists (or a concurrent insert wins
   * the race), we return the existing award instead of throwing, so event
   * handlers can safely retry.
   */
  async awardBadge(input: AwardBadgeInput): Promise<BadgeAward> {
    const { userId, badgeId, awardedAt } = input;

    const existing = await this.badgeAwards.findOne({
      where: { userId, badgeId },
    });
    if (existing) {
      return existing;
    }

    try {
      const award = this.badgeAwards.create({
        userId,
        badgeId,
        awardedAt: awardedAt ?? new Date(),
      });
      return await this.badgeAwards.save(award);
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        const existingAfterRace = await this.badgeAwards.findOne({
          where: { userId, badgeId },
        });
        if (existingAfterRace) {
          return existingAfterRace;
        }
      }
      throw error;
    }
  }

  /**
   * Event-handler entry point. Safe to retry: duplicate awards are treated as
   * a no-op and never surface as errors.
   */
  async handleBadgeAwardEvent(input: AwardBadgeInput): Promise<BadgeAward> {
    return this.awardBadge(input);
  }

  /**
   * Revoke a badge award by identifier idempotently.
   *
   * If the award is already revoked, this is a no-op and returns the existing
   * award without writing a duplicate audit entry. Throws NotFoundException
   * when the award does not exist.
   */
  async revokeBadge(awardId: string, revokedBy?: string): Promise<BadgeAward> {
    const award = await this.badgeAwards.findOne({ where: { id: awardId } });
    if (!award) {
      throw new NotFoundException(`Badge award ${awardId} not found`);
    }

    if (award.revokedAt) {
      return award;
    }

    award.revokedAt = new Date();
    if (revokedBy !== undefined) {
      award.revokedBy = revokedBy;
    }
    const saved = await this.badgeAwards.save(award);

    await this.recordRevocationAudit(saved, revokedBy);
    return saved;
  }

  private async recordRevocationAudit(
    award: BadgeAward,
    revokedBy?: string,
  ): Promise<void> {
    // Audit entry is recorded once per revocation; repeat calls short-circuit
    // above because revokedAt is already set.
    const auditRepo = (this.badgeAwards.manager as unknown as {
      getRepository?: (entity: unknown) => Repository<unknown>;
    })?.getRepository?.('BadgeAuditLog');
    if (!auditRepo) {
      return;
    }
    await auditRepo.save({
      action: 'BADGE_REVOKED',
      awardId: award.id,
      userId: award.userId,
      badgeId: award.badgeId,
      performedBy: revokedBy ?? null,
      createdAt: new Date(),
    });
  }

  private isUniqueViolation(error: unknown): boolean {
    const code = (error as { code?: string; driverError?: { code?: string } })
      ?.code ?? (error as { driverError?: { code?: string } })?.driverError?.code;
    // Postgres unique_violation = 23505, MySQL = ER_DUP_ENTRY, SQLite = SQLITE_CONSTRAINT
    return (
      code === '23505' ||
      code === 'ER_DUP_ENTRY' ||
      code === 'SQLITE_CONSTRAINT' ||
      code === 'SQLITE_CONSTRAINT_UNIQUE'
    );
  }
}
