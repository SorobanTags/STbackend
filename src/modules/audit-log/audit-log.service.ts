import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { addUtcDays, parseRangeEnd } from '../../common/utils/date.util';
import { PrismaService } from '../../common/prisma/prisma.service';
import { AuditAction, AuditOutcome, AuditTargetType, Prisma } from '@prisma/client';
import { CreateAuditLogDto } from './dto/create-audit-log.dto';
import { QueryAuditLogDto } from './dto/query-audit-log.dto';
import { getCorrelationId } from '../../common/logging/logger.module';

export interface AuditLogCsvRow {
  actorId: string | null;
  actor: { name: string | null; email: string | null } | null;
  action: AuditAction;
  targetType: AuditTargetType;
  targetId: string | null;
  metadata: unknown;
  ipAddress: string | null;
  outcome: AuditOutcome;
  correlationId: string | null;
  createdAt: Date;
}

@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);
  private readonly sensitiveKeys =
    /(?:password|passwd|secret|token|authorization|cookie|private.?key|recovery.?codes?|totp.?code|signature|signed.?nonce)/i;
  private readonly retentionDays: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {
    this.retentionDays = this.configService.get<number>('AUDIT_LOG_RETENTION_DAYS', 90);
  }

  async createEntry(actorId: string, dto: CreateAuditLogDto) {
    const safeActorId = this.sanitizeText(actorId);
    const safeTargetId = this.sanitizeText(dto.targetId);
    const safeCorrelationId = this.sanitizeText(
      dto.correlationId ?? getCorrelationId(),
    );
    const safeIpAddress = dto.ipAddress
      ? this.sanitizeText(dto.ipAddress)
      : undefined;
    const safeMetadata = dto.metadata
      ? this.redactAndSanitize(dto.metadata)
      : null;

    try {
      const entry = await this.prisma.adminAuditLog.create({
        data: {
          actorId: safeActorId,
          action: dto.action,
          targetType: dto.targetType,
          targetId: safeTargetId,
          metadata: safeMetadata as Prisma.InputJsonObject | null,
          ipAddress: safeIpAddress,
          outcome: dto.outcome ?? AuditOutcome.SUCCESS,
          correlationId: safeCorrelationId,
        },
      });
      this.logger.log({
        event: 'audit_record_created',
        audit: {
          actorId: safeActorId,
          action: dto.action,
          targetType: dto.targetType,
          targetId: safeTargetId,
          outcome: dto.outcome ?? AuditOutcome.SUCCESS,
          correlationId: safeCorrelationId,
          ipAddress: safeIpAddress,
        },
      });
      return entry;
    } catch (error) {
      this.logger.error({
        event: 'audit_record_failed',
        audit: {
          action: dto.action,
          targetType: dto.targetType,
          targetId: safeTargetId,
          outcome: dto.outcome ?? AuditOutcome.FAILURE,
          correlationId: safeCorrelationId,
        },
      });
      return null;
    }
  }

  private sanitizeText(value: unknown, maxLength = 512): string | undefined {
    if (value === undefined || value === null) return undefined;
    return String(value)
      .replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxLength);
  }

  private redactAndSanitize(value: unknown, depth = 0): unknown {
    if (depth > 8) return '[TRUNCATED]';
    if (Array.isArray(value)) {
      return value.map((item) => this.redactAndSanitize(item, depth + 1));
    }
    if (value && typeof value === 'object') {
      const result: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) {
        const safeKey = this.sanitizeText(key, 128) ?? 'invalid';
        result[safeKey] = this.sensitiveKeys.test(key)
          ? '[REDACTED]'
          : this.redactAndSanitize(item, depth + 1);
      }
      return result;
    }
    if (typeof value === 'string') {
      return this.sanitizeText(value);
    }
    return value;
  }

  async findAll(query: QueryAuditLogDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const where = this.buildWhere(query);

    const [data, total] = await Promise.all([
      this.prisma.adminAuditLog.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: { actor: { select: { name: true, email: true } } },
      }),
      this.prisma.adminAuditLog.count({ where }),
    ]);

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async exportAuditLogCsv(query: QueryAuditLogDto): Promise<string> {
    const where = this.buildWhere(query);
    const batchSize = 500;
    let skip = 0;
    let hasMore = true;

    const lines: string[] = [];
    let headerWritten = false;

    while (hasMore) {
      const batch = (await this.prisma.adminAuditLog.findMany({
        where,
        skip,
        take: batchSize,
        orderBy: { createdAt: 'desc' },
        include: { actor: { select: { name: true, email: true } } },
      })) as AuditLogCsvRow[];

      if (!headerWritten) {
        lines.push(this.csvHeader());
        headerWritten = true;
      }

      for (const row of batch) {
        lines.push(this.csvLine(row));
      }

      hasMore = batch.length === batchSize;
      skip += batchSize;
    }

    if (!headerWritten) {
      lines.push(this.csvHeader());
    }

    return lines.join('\n');
  }

  private csvHeader(): string {
    return [
      'createdAt',
      'actorId',
      'actorName',
      'actorEmail',
      'action',
      'targetType',
      'targetId',
      'ipAddress',
      'outcome',
      'correlationId',
      'metadata',
    ].join(',');
  }

  private csvLine(row: AuditLogCsvRow): string {
    return [
      row.createdAt.toISOString(),
      row.actorId ?? '',
      row.actor?.name ?? '',
      row.actor?.email ?? '',
      row.action,
      row.targetType,
      row.targetId ?? '',
      row.ipAddress ?? '',
      row.outcome,
      row.correlationId ?? '',
      row.metadata ? JSON.stringify(row.metadata) : '',
    ]
      .map((value) => this.escape(String(value)))
      .join(',');
  }

  private escape(value: string): string {
    if (value.includes(',') || value.includes('"') || value.includes('\n')) {
      return `"${value.replace(/"/g, '""')}"`;
    }
    return value;
  }

  async purgeOldEntries() {
    const cutoff = addUtcDays(new Date(), -this.retentionDays);

    const result = await this.prisma.adminAuditLog.deleteMany({
      where: { createdAt: { lt: cutoff } },
    });

    this.logger.log(`Purged ${result.count} audit log entries older than ${this.retentionDays} days`);
    return result;
  }

  private buildWhere(query: QueryAuditLogDto) {
    const where: Record<string, unknown> = {};

    if (query.actorId) where.actorId = query.actorId;
    if (query.action) where.action = query.action;
    if (query.targetType) where.targetType = query.targetType;
    if (query.targetId) where.targetId = query.targetId;
    if (query.outcome) where.outcome = query.outcome;
    if (query.correlationId) where.correlationId = query.correlationId;
    if (query.from || query.to) {
      where.createdAt = {
        ...(query.from ? { gte: new Date(query.from) } : {}),
        ...(query.to ? { lte: parseRangeEnd(query.to) } : {}),
      };
    }

    return where;
  }
}
