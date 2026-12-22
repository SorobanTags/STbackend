import { BadRequestException, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TenantGuard } from './tenant.guard';

describe('TenantGuard', () => {
  const reflector = { getAllAndOverride: jest.fn() } as unknown as Reflector;
  const guard = new TenantGuard(reflector);

  const context = (request: any): ExecutionContext =>
    ({
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => request }),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('allows routes that do not require a tenant', () => {
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(false);
    expect(guard.canActivate(context({}))).toBe(true);
  });

  it('allows when a tenant is resolved for a protected route', () => {
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(true);
    expect(guard.canActivate(context({ tenantId: 'tenant-1' }))).toBe(true);
  });

  it('rejects when a tenant is required but missing', () => {
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(true);
    expect(() => guard.canActivate(context({}))).toThrow(BadRequestException);
  });
});
