import { BadRequestException } from '@nestjs/common';
import { tenantContext } from './tenant-context';
import { TenantContextService } from './tenant-context.service';

describe('TenantContextService', () => {
  let service: TenantContextService;

  beforeEach(() => {
    service = new TenantContextService();
  });

  it('exposes no tenant outside of a run callback', () => {
    expect(service.getContext()).toBeUndefined();
    expect(service.getTenantId()).toBeUndefined();
    expect(service.getTenantSlug()).toBeUndefined();
    expect(() => service.requireTenantId()).toThrow(BadRequestException);
  });

  it('propagates tenant context through nested async work and restores it afterwards', async () => {
    const value = await service.run({ tenantId: 'tenant-1', tenantSlug: 'acme' }, async () => {
      expect(service.getTenantId()).toBe('tenant-1');
      expect(service.getTenantSlug()).toBe('acme');
      await Promise.resolve();
      expect(tenantContext.getTenantId()).toBe('tenant-1');
      return service.requireTenantId();
    });

    expect(value).toBe('tenant-1');
    expect(service.getTenantId()).toBeUndefined();
  });

  it('supports nested tenant contexts isolated per async execution', async () => {
    await service.run({ tenantId: 'outer', tenantSlug: 'outer' }, async () => {
      await Promise.all([
        Promise.resolve().then(() => expect(service.getTenantId()).toBe('outer')),
        service.run({ tenantId: 'inner', tenantSlug: 'inner' }, async () => {
          await Promise.resolve();
          expect(service.getTenantId()).toBe('inner');
        }),
      ]);
      expect(service.getTenantId()).toBe('outer');
    });
  });
});
