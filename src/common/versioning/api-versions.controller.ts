// api-versions.controller.ts — issue #186: version and deprecation discovery.
import { Controller, Get, Injectable, OnModuleInit, RequestMethod, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { Roles, RolesGuard } from '../guards/roles.guard';
import { API_DEPRECATION_KEY, DeprecationInfo, resolveApiVersion } from './api-version';
import { DeprecationUsageService } from './deprecation-usage.service';

export interface DeprecatedRoute {
  method: string;
  path: string;
  since: string;
  sunset: string;
  kind: string;
  replacement: string | null;
  link: string | null;
}

const joinPath = (...parts: (string | undefined)[]) =>
  '/' + parts.flatMap((p) => (p ?? '').split('/')).filter(Boolean).join('/');

/** Finds every @Deprecated route once at boot. */
@Injectable()
export class DeprecatedRouteRegistry implements OnModuleInit {
  private routes: DeprecatedRoute[] = [];

  constructor(
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    const prefix = this.config.get<string>('API_PREFIX', 'api/v1');
    const found: DeprecatedRoute[] = [];
    for (const wrapper of this.discovery.getControllers()) {
      const { instance, metatype } = wrapper;
      if (!instance || !metatype) continue;
      const base = [].concat(Reflect.getMetadata(PATH_METADATA, metatype) ?? '')[0] as string;
      const classInfo = this.reflector.get<DeprecationInfo>(API_DEPRECATION_KEY, metatype);
      const proto = Object.getPrototypeOf(instance);
      for (const name of this.scanner.getAllMethodNames(proto)) {
        const handler = proto[name];
        const info = this.reflector.get<DeprecationInfo>(API_DEPRECATION_KEY, handler) ?? classInfo;
        if (!info || Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
        const sub = [].concat(Reflect.getMetadata(PATH_METADATA, handler) ?? '')[0] as string;
        found.push({
          method: RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler)] ?? 'ALL',
          path: joinPath(prefix, base, sub),
          since: info.sinceDate.toISOString(),
          sunset: info.sunsetDate.toISOString(),
          kind: info.kind ?? 'standard',
          replacement: info.replacement ?? null,
          link: info.link ?? null,
        });
      }
    }
    this.routes = found.sort((a, b) => a.sunset.localeCompare(b.sunset));
  }

  list(): DeprecatedRoute[] {
    return [...this.routes];
  }
}

@ApiTags('meta')
@Controller('meta/api-versions')
export class ApiVersionsController {
  constructor(
    private readonly registry: DeprecatedRouteRegistry,
    private readonly usage: DeprecationUsageService,
    private readonly config: ConfigService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Current API version, supported versions and scheduled removals' })
  versions() {
    const current = resolveApiVersion(this.config.get<string>('API_PREFIX', 'api/v1'));
    return {
      current,
      supported: [current],
      policy: 'docs/API_VERSIONING.md',
      deprecations: this.registry.list(),
    };
  }

  @Get('usage')
  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Calls to deprecated routes on this instance since it started (admin)' })
  deprecatedUsage() {
    return this.usage.snapshot();
  }
}
