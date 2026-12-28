import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CronMonitorService } from './cron-monitor.service';
import { CronMonitorController } from './cron-monitor.controller';
import { CronMonitorScheduler } from './cron-monitor.scheduler';
import { ScheduledTasksService } from './scheduled-tasks.service';
import { ScheduledTasksController } from './scheduled-tasks.controller';

@Module({
  imports: [ConfigModule],
  controllers: [CronMonitorController, ScheduledTasksController],
  providers: [CronMonitorService, CronMonitorScheduler, ScheduledTasksService],
  exports: [CronMonitorService], // export so any cron service can call .start() / .run()
})
export class CronMonitorModule {}
