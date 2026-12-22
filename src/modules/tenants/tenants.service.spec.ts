import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { TenantStatus } from '@prisma/client';
import { TenantsService, slugifyTenantName } from './tenants.service';

const makeTenant = (over: Record<string, any> = {}) => ({
  id: 'tenant-1',
  name: 'Acme Academy',
  slug: 'acme-academy',
  domain: 'acme.example.com',
  status: TenantStatus.ACTIVE,
  settings: null,
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
  ...over,
});

describe('TenantsService', () => {
  let service: TenantsService;
  const prisma = {
    tenant: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
    $transaction: jest.fn((operations: Promise<unknown>[]) => Promise.all(operations)),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new TenantsService(prisma as any);
  });

  describe('slugifyTenantName', () => {
    it('normalizes names into URL-safe slugs', () => {
      expect(slugifyTenantName('  Acme Academy!! ')).toBe('acme-academy');
      expect(slugifyTenantName('Fashion & Tailoring')).toBe('fashion-tailoring');
    });
  });

  describe('create', () => {
    it('creates an active tenant with a generated slug', async () => {
      const tenant = makeTenant({ domain: null });
      prisma.tenant.findFirst.mockResolvedValue(null);
      prisma.tenant.create.mockResolvedValue(tenant);

      const result = await service.create({ name: ' Acme Academy ' });

      expect(result).toEqual(tenant);
      expect(prisma.tenant.findFirst).toHaveBeenCalledWith({
        where: { OR: [{ slug: 'acme-academy' }] },
      });
      expect(prisma.tenant.create).toHaveBeenCalledWith({
        data: {
          name: 'Acme Academy',
          slug: 'acme-academy',
          domain: null,
          status: TenantStatus.ACTIVE,
        },
      });
    });

    it('normalizes explicit slug/domain and stores settings', async () => {
      prisma.tenant.findFirst.mockResolvedValue(null);
      prisma.tenant.create.mockResolvedValue(makeTenant());

      await service.create({
        name: 'Acme Academy',
        slug: 'Acme',
        domain: 'Acme.Example.com',
        settings: { currency: 'USD' },
      });

      expect(prisma.tenant.create).toHaveBeenCalledWith({
        data: {
          name: 'Acme Academy',
          slug: 'acme',
          domain: 'acme.example.com',
          status: TenantStatus.ACTIVE,
          settings: { currency: 'USD' },
        },
      });
    });

    it('rejects duplicate slugs and domains', async () => {
      prisma.tenant.findFirst.mockResolvedValueOnce(makeTenant());
      await expect(service.create({ name: 'Acme Academy' })).rejects.toThrow(
        new ConflictException('Tenant slug already exists'),
      );

      prisma.tenant.findFirst.mockResolvedValueOnce(
        makeTenant({ id: 'tenant-2', slug: 'existing', domain: 'acme.example.com' }),
      );
      await expect(
        service.create({ name: 'Other', slug: 'other', domain: 'acme.example.com' }),
      ).rejects.toThrow(new ConflictException('Tenant domain already exists'));
    });

    it('rejects names that cannot produce a valid slug', async () => {
      await expect(service.create({ name: '!!!' })).rejects.toThrow(BadRequestException);
      expect(prisma.tenant.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('findAll', () => {
    it('returns paginated tenants with clamped bounds', async () => {
      const tenants = [makeTenant()];
      prisma.tenant.findMany.mockResolvedValue(tenants);
      prisma.tenant.count.mockResolvedValue(1);

      const result = await service.findAll(0, 500);

      expect(prisma.tenant.findMany).toHaveBeenCalledWith({
        skip: 0,
        take: 100,
        orderBy: { createdAt: 'desc' },
      });
      expect(result).toEqual({
        data: tenants,
        meta: { total: 1, page: 1, limit: 100 },
      });
    });
  });

  describe('lookup', () => {
    it('returns a tenant by id or throws NotFound', async () => {
      const tenant = makeTenant();
      prisma.tenant.findUnique.mockResolvedValueOnce(tenant);
      await expect(service.findOne('tenant-1')).resolves.toEqual(tenant);

      prisma.tenant.findUnique.mockResolvedValueOnce(null);
      await expect(service.findOne('missing')).rejects.toThrow(NotFoundException);
    });

    it('looks up by id, slug, or domain', async () => {
      prisma.tenant.findFirst.mockResolvedValue(makeTenant());

      await service.findByIdentifier(' Acme.Example.com ');

      expect(prisma.tenant.findFirst).toHaveBeenCalledWith({
        where: {
          OR: [
            { id: 'Acme.Example.com' },
            { slug: 'acme.example.com' },
            { domain: 'acme.example.com' },
          ],
        },
      });
    });

    it('returns null for blank identifiers', async () => {
      await expect(service.findByIdentifier('   ')).resolves.toBeNull();
      expect(prisma.tenant.findFirst).not.toHaveBeenCalled();
    });

    it('resolves only active tenants', async () => {
      prisma.tenant.findFirst.mockResolvedValueOnce(null);
      await expect(service.resolveActive('missing')).rejects.toThrow(NotFoundException);

      prisma.tenant.findFirst.mockResolvedValueOnce(
        makeTenant({ status: TenantStatus.SUSPENDED }),
      );
      await expect(service.resolveActive('acme')).rejects.toThrow(ForbiddenException);

      const active = makeTenant();
      prisma.tenant.findFirst.mockResolvedValueOnce(active);
      await expect(service.resolveActive('acme')).resolves.toEqual(active);
    });
  });

  describe('update', () => {
    it('updates tenant fields and clears domain when null is supplied', async () => {
      const current = makeTenant();
      const updated = makeTenant({ name: 'New Name', domain: null });
      prisma.tenant.findUnique.mockResolvedValue(current);
      prisma.tenant.findFirst.mockResolvedValue(null);
      prisma.tenant.update.mockResolvedValue(updated);

      const result = await service.update('tenant-1', {
        name: 'New Name',
        slug: 'acme-academy',
        domain: null as any,
      });

      expect(result).toEqual(updated);
      expect(prisma.tenant.findFirst).not.toHaveBeenCalled();
      expect(prisma.tenant.update).toHaveBeenCalledWith({
        where: { id: 'tenant-1' },
        data: { name: 'New Name', slug: 'acme-academy', domain: null },
      });
    });

    it('checks conflicts when slug or domain changes', async () => {
      prisma.tenant.findUnique.mockResolvedValue(makeTenant());
      prisma.tenant.findFirst.mockResolvedValue(
        makeTenant({ id: 'tenant-2', slug: 'taken', domain: 'taken.example.com' }),
      );

      await expect(
        service.update('tenant-1', { slug: 'taken', domain: 'new.example.com' }),
      ).rejects.toThrow(ConflictException);

      expect(prisma.tenant.findFirst).toHaveBeenCalledWith({
        where: {
          id: { not: 'tenant-1' },
          OR: [{ slug: 'taken' }, { domain: 'new.example.com' }],
        },
      });
    });

    it('rejects missing tenants and invalid slug overrides', async () => {
      prisma.tenant.findUnique.mockResolvedValueOnce(null);
      await expect(service.update('missing', { name: 'Nope' })).rejects.toThrow(
        NotFoundException,
      );

      prisma.tenant.findUnique.mockResolvedValueOnce(makeTenant());
      await expect(service.update('tenant-1', { slug: 'Invalid Slug' })).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('status changes', () => {
    it('suspends and activates an existing tenant', async () => {
      const tenant = makeTenant();
      prisma.tenant.findUnique.mockResolvedValue(tenant);
      prisma.tenant.update
        .mockResolvedValueOnce({ ...tenant, status: TenantStatus.SUSPENDED })
        .mockResolvedValueOnce(tenant);

      await expect(service.suspend('tenant-1')).resolves.toMatchObject({
        status: TenantStatus.SUSPENDED,
      });
      expect(prisma.tenant.update).toHaveBeenNthCalledWith(1, {
        where: { id: 'tenant-1' },
        data: { status: TenantStatus.SUSPENDED },
      });

      await expect(service.activate('tenant-1')).resolves.toMatchObject({
        status: TenantStatus.ACTIVE,
      });
      expect(prisma.tenant.update).toHaveBeenNthCalledWith(2, {
        where: { id: 'tenant-1' },
        data: { status: TenantStatus.ACTIVE },
      });
    });
  });
});
