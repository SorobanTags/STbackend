import { ExecutionContext, NotFoundException } from '@nestjs/common';
import { resolveCurrentTenant } from './current-tenant.decorator';

function makeCtx(tenant: unknown): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({ tenant }),
    }),
  } as unknown as ExecutionContext;
}

describe('CurrentTenant decorator', () => {
  const tenant = { id: 'tenant-1', slug: 'acme', name: 'Acme' };

  it('returns the full tenant when no property is requested', () => {
    expect(resolveCurrentTenant(undefined, makeCtx(tenant))).toEqual(tenant);
  });

  it('returns a single tenant property', () => {
    expect(resolveCurrentTenant('id', makeCtx(tenant))).toBe('tenant-1');
  });

  it('throws NotFoundException when no tenant is resolved', () => {
    expect(() => resolveCurrentTenant(undefined, makeCtx(undefined))).toThrow(
      NotFoundException,
    );
  });
});
