// paginated.ts — issue #185: one response shape for every paginated list
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, PaginationQueryDto } from './pagination-query.dto';

export interface PaginationMeta {
  total: number;
  page: number;
  limit: number;
  pageCount: number;
  /** Alias of pageCount, matching GET /courses. */
  totalPages: number;
  hasNextPage: boolean;
}

export interface Paginated<T> {
  data: T[];
  meta: PaginationMeta;
}

/** Bounded page/limit plus Prisma skip/take. Tolerates missing or junk values. */
export function paginationArgs(query: PaginationQueryDto = {}) {
  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  const limit = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(Number(query.limit) || DEFAULT_PAGE_SIZE)));
  return { page, limit, skip: (page - 1) * limit, take: limit };
}

export function paginated<T>(data: T[], total: number, page: number, limit: number): Paginated<T> {
  const pageCount = Math.ceil(total / limit);
  return {
    data,
    meta: { total, page, limit, pageCount, totalPages: pageCount, hasNextPage: page < pageCount },
  };
}

/**
 * Runs findMany + count for the same `where` and wraps them.
 * `delegate` is a Prisma model delegate, e.g. `prisma.examAttempt`.
 */
export async function paginate<T>(
  delegate: { findMany(args: any): Promise<T[]>; count(args: any): Promise<number> },
  args: { where?: unknown; orderBy?: unknown; include?: unknown; select?: unknown },
  query: PaginationQueryDto = {},
): Promise<Paginated<T>> {
  const { page, limit, skip, take } = paginationArgs(query);
  const [data, total] = await Promise.all([
    delegate.findMany({ ...args, skip, take }),
    delegate.count({ where: args.where }),
  ]);
  return paginated(data, total, page, limit);
}
