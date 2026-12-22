import { getTenantId } from './tenant-context-accessor';

export const TENANT_SCOPED_MODELS = new Set([
  'User',
  'Course',
  'Enrollment',
  'Notification',
  'CourseReview',
  'WishlistItem',
  'LearningPath',
]);

const WHERE_ACTIONS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'update',
  'updateMany',
  'upsert',
  'delete',
  'deleteMany',
  'count',
  'aggregate',
  'groupBy',
]);

interface ScopedParams {
  model?: string | null;
  action: string;
  args?: Record<string, any>;
}

function withTenantId(data: any, tenantId: string): any {
  if (Array.isArray(data)) {
    return data.map((entry) => withTenantId(entry, tenantId));
  }
  if (!data || typeof data !== 'object') {
    return data;
  }
  return { ...data, tenantId };
}

/**
 * Applies the active tenant id to Prisma query args for tenant-scoped models.
 * With no tenant context, queries keep legacy single-tenant behavior.
 */
export function scopePrismaParams<T extends ScopedParams>(
  params: T,
  tenantId?: string | null,
): T & { args?: Record<string, any> } {
  if (!tenantId || !params.model || !TENANT_SCOPED_MODELS.has(params.model)) {
    return params;
  }

  const args = { ...(params.args ?? {}) };

  if (params.action === 'create' || params.action === 'createMany') {
    args.data = withTenantId(args.data, tenantId);
  } else if (params.action === 'upsert') {
    args.create = withTenantId(args.create, tenantId);
    args.where = { ...(args.where ?? {}), tenantId };
  } else if (WHERE_ACTIONS.has(params.action)) {
    args.where = { ...(args.where ?? {}), tenantId };
  } else {
    return params;
  }

  return { ...params, args };
}

export function createTenantMiddleware() {
  return async (params: any, next: (params: any) => Promise<any>) => {
    const tenantId = getTenantId();
    return next(scopePrismaParams(params, tenantId));
  };
}
