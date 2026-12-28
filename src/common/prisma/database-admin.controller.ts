// database-admin.controller.ts — issues #245 and #246 (admin only)
import { Controller, Delete, Get, HttpCode, HttpStatus, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { Roles, RolesGuard } from '../guards/roles.guard';
import { PartitionMaintenanceService, PARTITIONED_TABLES } from './partition-maintenance.service';
import { PrismaService } from './prisma.service';

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('admin/database')
export class DatabaseAdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly partitions: PartitionMaintenanceService,
  ) {}

  @Get('queries')
  @ApiOperation({ summary: 'Query stats on this instance: slowest, most time-consuming and most frequent statements' })
  queries(@Query('limit') limit?: string) {
    const n = Number.parseInt(limit ?? '', 10);
    return this.prisma.queryLogger.snapshot(Number.isFinite(n) ? Math.min(Math.max(n, 1), 100) : 20);
  }

  @Delete('queries')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Reset query stats on this instance' })
  resetQueries() {
    this.prisma.queryLogger.reset();
  }

  @Get('partitions')
  @ApiOperation({ summary: 'Partitions of each partitioned table with bounds, row estimates and size' })
  async listPartitions() {
    return Promise.all(
      PARTITIONED_TABLES.map(async ({ table }) => ({ table, partitions: await this.partitions.listPartitions(table) })),
    );
  }

  @Post('partitions/maintain')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Create upcoming partitions and apply retention now (also runs daily at 03:15 UTC)' })
  maintain() {
    return this.partitions.runMaintenance();
  }
}
