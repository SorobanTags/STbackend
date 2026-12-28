// content-search.service.ts — issue #206: full-text search across course content
//
// Course discovery stays on Meilisearch (SearchService). This searches the
// content *inside* published courses — lessons and Q&A — with PostgreSQL full
// text search, so it needs no extra infrastructure and is never stale.
// Expression GIN indexes back each to_tsvector (migration
// 20261222010000_content_search_and_scheduled_tasks).
import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';

export const CONTENT_TYPES = ['lesson', 'question'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

export interface ContentSearchParams {
  q: string;
  types?: ContentType[];
  courseId?: string;
  page?: number;
  limit?: number;
}

export interface ContentHit {
  type: ContentType;
  id: string;
  title: string;
  /** Matched text with hits wrapped in <mark>…</mark>; HTML in the source is escaped. */
  snippet: string;
  courseId: string;
  courseTitle: string;
  lessonId: string;
  rank: number;
}

const MAX_QUERY_LENGTH = 200;
const HEADLINE_OPTS = 'StartSel=<<<, StopSel=>>>, MaxWords=35, MinWords=12, MaxFragments=2, FragmentDelimiter=" … "';

/** Escape HTML, then turn the headline markers into <mark> tags. */
export function toSafeSnippet(raw: string | null): string {
  const escaped = (raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
  return escaped.replace(/&lt;&lt;&lt;/g, '<mark>').replace(/&gt;&gt;&gt;/g, '</mark>');
}

@Injectable()
export class ContentSearchService {
  constructor(private readonly prisma: PrismaService) {}

  async search(params: ContentSearchParams) {
    const q = (params.q ?? '').trim();
    if (q.length < 2) throw new BadRequestException('q must be at least 2 characters');
    if (q.length > MAX_QUERY_LENGTH) throw new BadRequestException(`q must be at most ${MAX_QUERY_LENGTH} characters`);
    const types = params.types?.length ? params.types : [...CONTENT_TYPES];
    for (const t of types) {
      if (!(CONTENT_TYPES as readonly string[]).includes(t)) {
        throw new BadRequestException(`type must be one of: ${CONTENT_TYPES.join(', ')}`);
      }
    }
    const page = Math.max(1, Math.floor(params.page ?? 1));
    const limit = Math.min(50, Math.max(1, Math.floor(params.limit ?? 20)));
    const offset = (page - 1) * limit;
    const courseFilter = params.courseId ? Prisma.sql`AND c."id" = ${params.courseId}` : Prisma.empty;

    const parts: Prisma.Sql[] = [];
    if (types.includes('lesson')) {
      // Paid lesson bodies are matched but never quoted: their snippet comes from
      // the title/description, so search can't be used to read paid content.
      parts.push(Prisma.sql`
        SELECT 'lesson' AS "type", l."id", l."title",
               ts_headline('english',
                 CASE WHEN l."isFree" THEN coalesce(l."description", '') || ' ' || coalesce(l."content", '')
                      ELSE l."title" || ' ' || coalesce(l."description", '') END,
                 query, ${HEADLINE_OPTS}) AS "snippet",
               c."id" AS "courseId", c."title" AS "courseTitle", l."id" AS "lessonId",
               ts_rank_cd(
                 setweight(to_tsvector('english', l."title"), 'A') ||
                 setweight(to_tsvector('english', coalesce(l."description", '')), 'B') ||
                 setweight(to_tsvector('english', coalesce(l."content", '')), 'C'),
                 query) AS "rank"
        FROM "lessons" l
        JOIN "course_modules" m ON m."id" = l."moduleId"
        JOIN "courses" c ON c."id" = m."courseId"
        , websearch_to_tsquery('english', ${q}) query
        WHERE c."status" = 'ACTIVE' ${courseFilter}
          AND to_tsvector('english', l."title" || ' ' || coalesce(l."description", '') || ' ' || coalesce(l."content", '')) @@ query`);
    }
    if (types.includes('question')) {
      parts.push(Prisma.sql`
        SELECT 'question' AS "type", qn."id", qn."title",
               ts_headline('english', qn."content", query, ${HEADLINE_OPTS}) AS "snippet",
               c."id" AS "courseId", c."title" AS "courseTitle", l."id" AS "lessonId",
               ts_rank_cd(
                 setweight(to_tsvector('english', qn."title"), 'A') ||
                 setweight(to_tsvector('english', qn."content"), 'B'),
                 query) AS "rank"
        FROM "questions" qn
        JOIN "lessons" l ON l."id" = qn."lessonId"
        JOIN "course_modules" m ON m."id" = l."moduleId"
        JOIN "courses" c ON c."id" = m."courseId"
        , websearch_to_tsquery('english', ${q}) query
        WHERE c."status" = 'ACTIVE' ${courseFilter}
          AND to_tsvector('english', qn."title" || ' ' || qn."content") @@ query`);
    }

    const union = Prisma.join(parts, ' UNION ALL ');
    const [rows, totals] = await Promise.all([
      this.prisma.$queryRaw<Array<Omit<ContentHit, 'rank'> & { rank: number | string }>>(Prisma.sql`
        SELECT * FROM (${union}) hits
        ORDER BY "rank" DESC, "id" ASC
        LIMIT ${limit} OFFSET ${offset}`),
      this.prisma.$queryRaw<Array<{ total: bigint | number }>>(Prisma.sql`
        SELECT count(*) AS "total" FROM (${union}) hits`),
    ]);

    const total = Number(totals[0]?.total ?? 0);
    return {
      query: q,
      types,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      hits: rows.map((r) => ({ ...r, snippet: toSafeSnippet(r.snippet), rank: Number(r.rank) })) as ContentHit[],
    };
  }
}
