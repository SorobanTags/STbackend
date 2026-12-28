import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../common/prisma/prisma.service';
import {
  ANALYTICS_EVENT_TYPES,
  TrackAnalyticsEventDto,
} from './dto/track-analytics-event.dto';

const MAX_RANGE_DAYS = 90;
const MAX_RAW_PAGE_SIZE = 200;
const MAX_EXPORT_ROWS = 50_000;
const MAX_BATCH_SIZE = 100;
const MAX_PROPERTIES_BYTES = 16_384;

const KNOWN_EVENT_TYPES = new Set([
  'page_view',
  'click',
  'course_enrolled',
  'lesson_completed',
  'search',
  'login',
  'signup',
]);

export interface TrackEventInput {
  eventType: string;
  path?: string;
  properties?: Record<string, unknown>;
}

export interface TrackEventContext {
  userId?: string;
  ipAddress?: string;
  userAgent?: string;
}

export interface TrackEventsBatchInput {
  events: TrackEventInput[];
}

export interface QueryRawEventsInput {
  eventType?: string;
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
}

export interface RejectedEvent {
  index: number;
  reason: string;
}

export interface TrackEventsBatchResult {
  ingested: number;
  requested: number;
  rejected: RejectedEvent[];
}

@Injectable()
export class AnalyticsService {
  private readonly logger = new Logger(AnalyticsService.name);

  constructor(private readonly prisma: PrismaService) {}

  async trackEvent(dto: TrackAnalyticsEventDto, context: TrackEventContext = {}) {
    this.validateEventPayload(dto);

    return this.prisma.analyticsEvent.create({
      data: {
        eventType: dto.eventType.trim(),
        path: dto.path ?? null,
        properties: (dto.properties ?? {}) as any,
        userId: context.userId ?? null,
        ipAddress: context.ipAddress ?? null,
        userAgent: context.userAgent ?? null,
      },
    });
  }

  /**
   * Batch-ingests analytics events.
   *
   * Invalid events are skipped rather than rejecting the whole batch. The
   * returned object reports `ingested` (rows actually written), `requested`
   * (events submitted) and `rejected` (index + reason for each skipped event).
   * A `createMany` count lower than the number of valid events is surfaced via
   * `ingested` so callers can detect partial writes.
   */
  async trackEventsBatch(
    dto: { events: TrackAnalyticsEventDto[] },
    context: TrackEventContext = {},
  ): Promise<TrackEventsBatchResult> {
    if (!dto.events || dto.events.length === 0) {
      throw new BadRequestException('events array must not be empty');
    }

    if (dto.events.length > MAX_BATCH_SIZE) {
      throw new BadRequestException(
        `Batch size exceeds maximum of ${MAX_BATCH_SIZE}`,
      );
    }

    const valid: TrackAnalyticsEventDto[] = [];
    const rejected: RejectedEvent[] = [];

    dto.events.forEach((event, index) => {
      try {
        this.validateEventPayload(event);
        valid.push(event);
      } catch (error) {
        rejected.push({
          index,
          reason:
            error instanceof BadRequestException
              ? error.message
              : 'invalid event payload',
        });
      }
    });

    let ingested = 0;
    if (valid.length > 0) {
      const result = await this.prisma.analyticsEvent.createMany({
        data: valid.map((event) => ({
          eventType: event.eventType.trim(),
          path: event.path ?? null,
          properties: (event.properties ?? {}) as any,
          userId: context.userId ?? null,
          ipAddress: context.ipAddress ?? null,
          userAgent: context.userAgent ?? null,
        })),
      });
      ingested = result.count;

      if (ingested < valid.length) {
        this.logger.warn(
          `Analytics batch partial write: ingested ${ingested} of ${valid.length} valid events`,
        );
      }
    }

    return {
      ingested,
      requested: dto.events.length,
      rejected,
    };
  }

  validateEventPayload(dto: TrackAnalyticsEventDto): void {
    if (!dto || typeof dto !== 'object') {
      throw new BadRequestException('event payload must be an object');
    }

    if (!dto.eventType || typeof dto.eventType !== 'string' || !dto.eventType.trim()) {
      throw new BadRequestException('eventType is required');
    }

    const isKnown = (ANALYTICS_EVENT_TYPES as readonly string[]).includes(dto.eventType);
    const isCustom = /^[a-z0-9_]+\.[a-z0-9_]+$/i.test(dto.eventType);
    if (!isKnown && !isCustom) {
      throw new BadRequestException(`unknown eventType: ${dto.eventType}`);
    }

    if (dto.properties !== undefined) {
      if (
        dto.properties === null ||
        typeof dto.properties !== 'object' ||
        Array.isArray(dto.properties)
      ) {
        throw new BadRequestException('properties must be a plain object');
      }

      const size = Buffer.byteLength(JSON.stringify(dto.properties), 'utf8');
      if (size > MAX_PROPERTIES_BYTES) {
        throw new BadRequestException('properties payload too large');
      }
    }
  }

  async getVolumeByEventType(from?: string, to?: string) {
    const rows = await this.prisma.analyticsEvent.groupBy({
      by: ['eventType'],
      where: { occurredAt: this.boundedRange(from, to) },
      _count: { _all: true },
    });

    const byEventType = rows.map((row: any) => ({
      eventType: row.eventType,
      count: row._count?._all ?? 0,
    }));
    const total = byEventType.reduce((sum, row) => sum + row.count, 0);

    return { total, byEventType };
  }

  async queryRawEvents(input: QueryRawEventsInput) {
    const page = Math.max(1, input.page ?? 1);
    const limit = Math.min(MAX_RAW_PAGE_SIZE, Math.max(1, input.limit ?? 20));

    const where: any = {
      occurredAt: this.boundedRange(input.from, input.to),
    };
    if (input.eventType) {
      where.eventType = input.eventType;
    }

    const [data, total] = await Promise.all([
      this.prisma.analyticsEvent.findMany({
        where,
        orderBy: { occurredAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.analyticsEvent.count({ where }),
    ]);

    return {
      data,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /** CSV export of a bounded event range (at most MAX_EXPORT_ROWS rows). */
  async exportAnalyticsEventsCsv(input: QueryRawEventsInput): Promise<{ csv: string; rowCount: number }> {
    const where: any = { occurredAt: this.boundedRange(input.from, input.to) };
    if (input.eventType) where.eventType = input.eventType;

    const rows = await this.prisma.analyticsEvent.findMany({
      where,
      orderBy: { occurredAt: 'asc' },
      take: MAX_EXPORT_ROWS,
      select: { id: true, eventType: true, userId: true, sessionId: true, path: true, properties: true, occurredAt: true },
    });

    const esc = (v: unknown) => {
      const s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const header = 'id,eventType,userId,sessionId,path,properties,occurredAt';
    const lines = rows.map((r: any) =>
      [r.id, r.eventType, r.userId, r.sessionId, r.path, r.properties, r.occurredAt?.toISOString?.() ?? r.occurredAt]
        .map(esc)
        .join(','),
    );
    return { csv: [header, ...lines].join('\n') + '\n', rowCount: rows.length };
  }

  /**
   * Validates a required, at-most-90-day range and returns the Prisma filter.
   * Every read path goes through this so no query scans the whole table.
   */
  boundedRange(from?: string, to?: string, maxDays = MAX_RANGE_DAYS): { gte: Date; lte: Date } {
    if (!from || !to) throw new BadRequestException('Both from and to are required');
    const gte = new Date(from);
    const lte = new Date(to);
    if (Number.isNaN(gte.getTime()) || Number.isNaN(lte.getTime())) {
      throw new BadRequestException('from and to must be valid ISO dates');
    }
    if (gte > lte) throw new BadRequestException('from must be before to');
    if (lte.getTime() - gte.getTime() > maxDays * 24 * 60 * 60 * 1000) {
      throw new BadRequestException(`Date range must span at most ${maxDays} days`);
    }
    return { gte, lte };
  }
}
