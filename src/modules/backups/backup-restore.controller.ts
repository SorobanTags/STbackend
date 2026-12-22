// backup-restore.controller.ts — issue #198: restore a stored course backup.
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { IsBoolean, IsDateString, IsOptional } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Roles, RolesGuard } from '../../common/guards/roles.guard';
import { BackupRestoreService } from './backup-restore.service';

export class RestoreFromBackupDto {
  @ApiPropertyOptional({ default: false, description: 'Only return the preview; write nothing' })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({ description: 'ISO datetime to run the restore later' })
  @IsOptional()
  @IsDateString()
  scheduledFor?: string;

  @ApiPropertyOptional({ default: true, description: 'Back up the current course first so the restore can be undone' })
  @IsOptional()
  @IsBoolean()
  snapshotCurrent?: boolean;
}

@ApiTags('backups')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('backups/courses/export')
export class BackupRestoreController {
  constructor(private readonly backupRestore: BackupRestoreService) {}

  @Get(':backupId/restore-preview')
  @ApiOperation({ summary: 'Show what restoring this backup would change and delete' })
  preview(@Param('backupId') backupId: string) {
    return this.backupRestore.preview(backupId);
  }

  @Post(':backupId/restore')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Restore a stored course backup (takes a pre-restore snapshot of the current course first)',
  })
  restore(
    @Param('backupId') backupId: string,
    @CurrentUser('id') adminId: string,
    @Body() dto: RestoreFromBackupDto,
  ) {
    return this.backupRestore.restoreFromBackup(backupId, adminId, dto ?? {});
  }
}
