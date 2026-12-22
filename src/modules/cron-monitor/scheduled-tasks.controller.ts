// scheduled-tasks.controller.ts — issue #203: admin control over @Cron jobs
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Roles, RolesGuard } from '../../common/guards/roles.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { ScheduledTasksService } from './scheduled-tasks.service';
import { PauseScheduledTaskDto } from './dto/pause-scheduled-task.dto';

@ApiTags('scheduled-tasks')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('admin/scheduled-tasks')
export class ScheduledTasksController {
  constructor(private readonly tasks: ScheduledTasksService) {}

  @Get()
  @ApiOperation({ summary: 'List every scheduled task with its schedule, next run, pause state and last run' })
  list() {
    return this.tasks.list();
  }

  @Get(':name')
  @ApiParam({ name: 'name', example: 'cron-monitor-purge' })
  @ApiOperation({ summary: 'One scheduled task with its next 5 run times and last 10 runs' })
  get(@Param('name') name: string) {
    return this.tasks.get(name);
  }

  @Post(':name/pause')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop a task from running on schedule; persists across restarts' })
  pause(
    @Param('name') name: string,
    @CurrentUser('id') adminId: string,
    @Body() dto: PauseScheduledTaskDto,
  ) {
    return this.tasks.pause(name, adminId, dto?.reason);
  }

  @Post(':name/resume')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Put a paused task back on its schedule' })
  resume(@Param('name') name: string, @CurrentUser('id') adminId: string) {
    return this.tasks.resume(name, adminId);
  }

  @Post(':name/run')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Run a task now, outside its schedule',
    description: 'Returns immediately; follow the run in GET /cron-monitor/runs. 409 while a run is in progress.',
  })
  run(@Param('name') name: string, @CurrentUser('id') adminId: string) {
    return this.tasks.trigger(name, adminId);
  }
}
