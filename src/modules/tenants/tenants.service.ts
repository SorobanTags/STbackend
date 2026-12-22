import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Tenant, TenantStatus } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CreateTenantDto } from './dto/create-tenant.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function slugifyTenantName(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

@Injectable()
export class TenantsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateTenantDto): Promise<Tenant> {
    const name = dto.name.trim();
    const slug = (dto.slug ? dto.slug.trim().toLowerCase() : slugifyTenantName(name));
    if (!slug || !SLUG_PATTERN.test(slug)) {
      throw new BadRequestException('Unable to derive a valid tenant slug from the name');
    }
    const domain = dto.domain ? dto.domain.trim().toLowerCase() : null;

    const existing = await this.prisma.tenant.findFirst({
      where: {
        OR: [{ slug }, ...(domain ? [{ domain }] : [])],
      },
    });
    if (existing) {
      throw new ConflictException(
        existing.slug === slug ? 'Tenant slug already exists' : 'Tenant domain already exists',
      );
    }

    return this.prisma.tenant.create({
      data: {
        name,
        slug,
        domain,
        status: TenantStatus.ACTIVE,
        ...(dto.settings !== undefined
          ? { settings: dto.settings as Prisma.InputJsonValue }
          : {}),
      },
    });
  }

  async findAll(page = DEFAULT_PAGE, limit = DEFAULT_LIMIT) {
    const safePage = Math.max(1, Math.floor(page) || DEFAULT_PAGE);
    const safeLimit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit) || DEFAULT_LIMIT));
    const [data, total] = await this.prisma.$transaction([
      this.prisma.tenant.findMany({
        skip: (safePage - 1) * safeLimit,
        take: safeLimit,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.tenant.count(),
    ]);

    return {
      data,
      meta: { total, page: safePage, limit: safeLimit },
    };
  }

  async findOne(id: string): Promise<Tenant> {
    const tenant = await this.prisma.tenant.findUnique({ where: { id } });
    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }
    return tenant;
  }

  async findByIdentifier(identifier: string): Promise<Tenant | null> {
    const raw = identifier.trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();

    return this.prisma.tenant.findFirst({
      where: {
        OR: [{ id: raw }, { slug: lower }, { domain: lower }],
      },
    });
  }

  async resolveActive(identifier: string): Promise<Tenant> {
    const tenant = await this.findByIdentifier(identifier);
    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }
    if (tenant.status !== TenantStatus.ACTIVE) {
      throw new ForbiddenException('Tenant is suspended');
    }
    return tenant;
  }

  async update(id: string, dto: UpdateTenantDto): Promise<Tenant> {
    const current = await this.findOne(id);
    const slug =
      typeof dto.slug === 'string' ? dto.slug.trim().toLowerCase() : current.slug;
    const domain =
      dto.domain === undefined
        ? current.domain
        : dto.domain === null
          ? null
          : dto.domain.trim().toLowerCase();

    if (!SLUG_PATTERN.test(slug)) {
      throw new BadRequestException('Invalid tenant slug');
    }

    const conflictFilters: Array<{ slug: string } | { domain: string }> = [];
    if (slug !== current.slug) conflictFilters.push({ slug });
    if (domain && domain !== current.domain) conflictFilters.push({ domain });

    if (conflictFilters.length > 0) {
      const conflict = await this.prisma.tenant.findFirst({
        where: {
          id: { not: id },
          OR: conflictFilters,
        },
      });
      if (conflict) {
        throw new ConflictException(
          conflict.slug === slug ? 'Tenant slug already exists' : 'Tenant domain already exists',
        );
      }
    }

    return this.prisma.tenant.update({
      where: { id },
      data: {
        ...(typeof dto.name === 'string' ? { name: dto.name.trim() } : {}),
        slug,
        domain,
        ...(dto.settings !== undefined
          ? { settings: dto.settings as Prisma.InputJsonValue }
          : {}),
      },
    });
  }

  async suspend(id: string): Promise<Tenant> {
    await this.findOne(id);
    return this.prisma.tenant.update({
      where: { id },
      data: { status: TenantStatus.SUSPENDED },
    });
  }

  async activate(id: string): Promise<Tenant> {
    await this.findOne(id);
    return this.prisma.tenant.update({
      where: { id },
      data: { status: TenantStatus.ACTIVE },
    });
  }
}
