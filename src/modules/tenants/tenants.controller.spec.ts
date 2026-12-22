import { Reflector } from '@nestjs/core';
import { UserRole } from '@prisma/client';
import { REQUIRED_TENANT_KEY } from '../../common/guards/tenant.guard';
import { ROLES_KEY } from '../../common/guards/roles.guard';
import { TenantsController } from './tenants.controller';

describe('TenantsController', () => {
  const service = {
    create: jest.fn(),
    findAll: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
    suspend: jest.fn(),
    activate: jest.fn(),
  };
  const controller = new TenantsController(service as any);

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('delegates tenant administration operations to the service', async () => {
    const tenant = { id: 'tenant-1', slug: 'acme' };
    service.create.mockResolvedValue(tenant);
    service.findAll.mockResolvedValue({ data: [tenant], meta: { total: 1, page: 1, limit: 20 } });
    service.findOne.mockResolvedValue(tenant);
    service.update.mockResolvedValue(tenant);
    service.suspend.mockResolvedValue(tenant);
    service.activate.mockResolvedValue(tenant);

    await expect(controller.create({ name: 'Acme' })).resolves.toEqual(tenant);
    await expect(controller.findAll({ page: 1, limit: 20 })).resolves.toMatchObject({
      data: [tenant],
    });
    await expect(controller.findOne('tenant-1')).resolves.toEqual(tenant);
    await expect(controller.update('tenant-1', { name: 'Acme 2' })).resolves.toEqual(tenant);
    await expect(controller.suspend('tenant-1')).resolves.toEqual(tenant);
    await expect(controller.activate('tenant-1')).resolves.toEqual(tenant);

    expect(service.create).toHaveBeenCalledWith({ name: 'Acme' });
    expect(service.findAll).toHaveBeenCalledWith(1, 20);
    expect(service.findOne).toHaveBeenCalledWith('tenant-1');
    expect(service.update).toHaveBeenCalledWith('tenant-1', { name: 'Acme 2' });
    expect(service.suspend).toHaveBeenCalledWith('tenant-1');
    expect(service.activate).toHaveBeenCalledWith('tenant-1');
  });

  it('returns the resolved request tenant', () => {
    const tenant = { id: 'tenant-1', slug: 'acme' };
    expect(controller.current(tenant)).toEqual(tenant);
  });

  it('protects admin routes with JwtAuthGuard + RolesGuard(ADMIN) and marks current as tenant-required', () => {
    const methods = ['create', 'findAll', 'findOne', 'update', 'suspend', 'activate'] as const;
    for (const method of methods) {
      const handler = TenantsController.prototype[method];
      const roles = Reflect.getMetadata(ROLES_KEY, handler);
      const guards = Reflect.getMetadata('__guards__', handler) ?? [];
      expect(roles).toEqual([UserRole.ADMIN]);
      expect(guards).toHaveLength(2);
    }

    expect(Reflect.getMetadata(REQUIRED_TENANT_KEY, TenantsController.prototype.current)).toBe(
      true,
    );
    expect(new Reflector().getAllAndOverride(REQUIRED_TENANT_KEY, [
      TenantsController.prototype.current,
      TenantsController,
    ])).toBe(true);
  });
});
