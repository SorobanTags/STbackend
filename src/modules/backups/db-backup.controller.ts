// db-backup.controller.ts — issue #198: admin control of nightly database backups.
import { Controller, Get, HttpCode, HttpStatus, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Roles, RolesGuard } from '../../common/guards/roles.guard';
import { DbBackupService } from './db-backup.service';

@ApiTags('backups')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('backups/database')
export class DbBackupController {
  constructor(private readonly dbBackupService: DbBackupService) {}

  @Post('run')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Run a database backup now (pg_dump to S3); SKIPPED if one is already running or backups are disabled',
  })
  run() {
    return this.dbBackupService.runBackup();
  }

  @Get('status')
  @ApiOperation({ summary: 'Result of the most recent database backup run, and whether one is running' })
  status() {
    return { running: this.dbBackupService.isRunning(), lastRun: this.dbBackupService.getLastRunStatus() };
  }

  @Get('archives')
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOperation({ summary: 'List stored database backup archives, newest first, with their retention expiry' })
  archives(@Query('limit') limit?: string) {
    const parsed = Number.parseInt(limit ?? '', 10);
    return this.dbBackupService.listArchives(Number.isFinite(parsed) ? parsed : 50);
  }
}
