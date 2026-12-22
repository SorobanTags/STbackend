import { tenantContext } from './tenant-context';
import { createTenantMiddleware, scopePrismaParams } from './tenant-scoping';

describe('scopePrismaParams', () => {
  it('leaves params untouched without a tenant context', () => {
    const params = {
      model: 'Course',
      action: 'findMany',
      args: { where: { status: 'ACTIVE' } },
    };

    expect(scopePrismaParams(params, undefined)).toBe(params);
    expect(scopePrismaParams(params, null)).toBe(params);
  });

  it('leaves non-tenant models untouched even with a tenant context', () => {
    const params = { model: 'Tenant', action: 'findMany', args: {} };
    expect(scopePrismaParams(params, 'tenant-1')).toBe(params);
  });

  it('adds tenantId to read queries while preserving existing filters', () => {
    const result = scopePrismaParams(
      {
        model: 'Course',
        action: 'findMany',
        args: { where: { status: 'ACTIVE' }, take: 10 },
      },
      'tenant-1',
    );

    expect(result.args).toEqual({
      where: { status: 'ACTIVE', tenantId: 'tenant-1' },
      take: 10,
    });
  });

  it('adds tenantId to findUnique and count queries', () => {
    const findUnique = scopePrismaParams(
      { model: 'User', action: 'findUnique', args: { where: { id: 'u1' } } },
      'tenant-1',
    );
    const count = scopePrismaParams(
      { model: 'Enrollment', action: 'count', args: {} },
      'tenant-1',
    );

    expect(findUnique.args?.where).toEqual({ id: 'u1', tenantId: 'tenant-1' });
    expect(count.args?.where).toEqual({ tenantId: 'tenant-1' });
  });

  it('injects and enforces tenantId on create and createMany', () => {
    const create = scopePrismaParams(
      {
        model: 'Notification',
        action: 'create',
        args: { data: { userId: 'u1', tenantId: 'other-tenant' } },
      },
      'tenant-1',
    );
    const createMany = scopePrismaParams(
      {
        model: 'Course',
        action: 'createMany',
        args: { data: [{ id: 'c1' }, { id: 'c2', tenantId: 'other' }] },
      },
      'tenant-1',
    );

    expect(create.args?.data).toEqual({
      userId: 'u1',
      tenantId: 'tenant-1',
    });
    expect(createMany.args?.data).toEqual([
      { id: 'c1', tenantId: 'tenant-1' },
      { id: 'c2', tenantId: 'tenant-1' },
    ]);
  });

  it('scopes upsert where and create payloads', () => {
    const result = scopePrismaParams(
      {
        model: 'LearningPath',
        action: 'upsert',
        args: {
          where: { slug: 'tailoring' },
          create: { title: 'Tailoring' },
          update: { title: 'Updated' },
        },
      },
      'tenant-1',
    );

    expect(result.args?.where).toEqual({ slug: 'tailoring', tenantId: 'tenant-1' });
    expect(result.args?.create).toEqual({ title: 'Tailoring', tenantId: 'tenant-1' });
    expect(result.args?.update).toEqual({ title: 'Updated' });
  });

  it('scopes updateMany and deleteMany filters', () => {
    const updateMany = scopePrismaParams(
      { model: 'WishlistItem', action: 'updateMany', args: { where: { studentId: 's1' } } },
      'tenant-1',
    );
    const deleteMany = scopePrismaParams(
      { model: 'CourseReview', action: 'deleteMany', args: { where: { courseId: 'c1' } } },
      'tenant-1',
    );

    expect(updateMany.args?.where).toEqual({ studentId: 's1', tenantId: 'tenant-1' });
    expect(deleteMany.args?.where).toEqual({ courseId: 'c1', tenantId: 'tenant-1' });
  });

  it('leaves unsupported actions untouched', () => {
    const params = { model: 'Course', action: 'findRaw', args: { filter: {} } };
    expect(scopePrismaParams(params, 'tenant-1')).toBe(params);
  });
});

describe('createTenantMiddleware', () => {
  it('scopes queries using the active AsyncLocalStorage tenant', async () => {
    const middleware = createTenantMiddleware();
    const next = jest.fn(async (params: any) => params);

    await tenantContext.run({ tenantId: 'tenant-9', tenantSlug: 'nine' }, () =>
      middleware(
        { model: 'Course', action: 'findMany', args: { where: { status: 'ACTIVE' } } },
        next,
      ),
    );

    expect(next).toHaveBeenCalledWith({
      model: 'Course',
      action: 'findMany',
      args: { where: { status: 'ACTIVE', tenantId: 'tenant-9' } },
    });
  });

  it('passes params through when no tenant is active', async () => {
    const middleware = createTenantMiddleware();
    const next = jest.fn(async (params: any) => params);
    const params = { model: 'Course', action: 'findMany', args: {} };

    await middleware(params, next);

    expect(next).toHaveBeenCalledWith(params);
  });
});
