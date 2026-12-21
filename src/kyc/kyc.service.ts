import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

export type KycDocumentStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED';

export interface KycDocument {
  id: string;
  userId: string;
  type: string;
  status: KycDocumentStatus;
  expiresAt: Date | null;
  flaggedExpiredAt?: Date | null;
}

export interface KycDocumentRepository {
  findByUserId(userId: string): Promise<KycDocument[]>;
  findById(id: string): Promise<KycDocument | null>;
  findExpired(now: Date): Promise<KycDocument[]>;
  update(id: string, data: Partial<KycDocument>): Promise<KycDocument>;
}

@Injectable()
export class KycService {
  private readonly logger = new Logger(KycService.name);

  constructor(private readonly repository: KycDocumentRepository) {}

  /**
   * Determines whether a KYC document has expired at the given point in time.
   * Documents without an expiry date never expire.
   */
  isDocumentExpired(document: Pick<KycDocument, 'expiresAt'>, now: Date = new Date()): boolean {
    if (!document.expiresAt) {
      return false;
    }
    return document.expiresAt.getTime() <= now.getTime();
  }

  /**
   * Returns the documents for a user that require re-verification.
   */
  async getDocumentsRequiringReverification(userId: string, now: Date = new Date()): Promise<KycDocument[]> {
    const documents = await this.repository.findByUserId(userId);
    return documents.filter(
      (doc) => doc.status === 'APPROVED' && this.isDocumentExpired(doc, now),
    );
  }

  /**
   * Persists an expiry date for a submitted KYC document.
   */
  async setDocumentExpiry(documentId: string, expiresAt: Date): Promise<KycDocument> {
    const document = await this.repository.findById(documentId);
    if (!document) {
      throw new NotFoundException(`KYC document ${documentId} not found`);
    }
    return this.repository.update(documentId, { expiresAt });
  }

  /**
   * Scheduled job that scans KYC verifications and flags those whose
   * documents have expired so users can be prompted to re-verify.
   */
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async flagExpiredVerifications(now: Date = new Date()): Promise<KycDocument[]> {
    const expiredDocuments = await this.repository.findExpired(now);
    const flagged: KycDocument[] = [];

    for (const document of expiredDocuments) {
      if (document.status === 'EXPIRED' || document.flaggedExpiredAt) {
        continue;
      }
      const updated = await this.repository.update(document.id, {
        status: 'EXPIRED',
        flaggedExpiredAt: now,
      });
      flagged.push(updated);
    }

    if (flagged.length > 0) {
      this.logger.log(`Flagged ${flagged.length} expired KYC verification(s) for re-verification`);
    }

    return flagged;
  }
}
