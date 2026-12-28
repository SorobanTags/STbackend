// admin-export.controller.ts — issue #204: admin data exports
import { Controller, Get, Param, Query, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiProduces, ApiQuery, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Roles, RolesGuard } from '../../common/guards/roles.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { AdminExportService, EXPORT_ENTITIES, EXPORT_MAX_ROWS, ExportQuery } from './admin-export.service';

@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('admin/exports')
export class AdminExportController {
  constructor(private readonly exports: AdminExportService) {}

  @Get()
  @ApiOperation({ summary: 'List exportable datasets, their columns and filters' })
  list() {
    return this.exports.listEntities();
  }

  @Get(':entity')
  @ApiParam({ name: 'entity', enum: EXPORT_ENTITIES })
  @ApiQuery({ name: 'format', required: false, enum: ['csv', 'json'] })
  @ApiQuery({ name: 'from', required: false, description: 'ISO date, inclusive (on the dataset date field)' })
  @ApiQuery({ name: 'to', required: false, description: 'ISO date, inclusive' })
  @ApiQuery({ name: 'status', required: false, description: 'Status (role for users)' })
  @ApiProduces('text/csv', 'application/json')
  @ApiOperation({
    summary: 'Download a dataset as CSV or JSON',
    description: `Streams up to ${EXPORT_MAX_ROWS} rows. X-Export-Truncated: true means more rows matched; narrow the date range.`,
  })
  async download(
    @Param('entity') entity: string,
    @Query() query: ExportQuery,
    @CurrentUser('id') adminId: string,
    @Res() res: Response,
  ) {
    // Validates first, so bad requests get a normal 400 before any body is sent.
    const { matched, truncated } = await this.exports.count(entity, query);
    const format = query.format === 'json' ? 'json' : 'csv';
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${entity}-${stamp}.${format}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Export-Matched', String(matched));
    res.setHeader('X-Export-Truncated', String(truncated));

    try {
      await this.exports.stream(entity, query, (chunk) => res.write(chunk), adminId);
    } catch (err) {
      // Headers are gone; cut the connection so the client sees an incomplete file, not a valid one.
      res.destroy(err as Error);
      return;
    }
    res.end();
  }
}
