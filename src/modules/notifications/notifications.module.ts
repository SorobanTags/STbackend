// notifications.module.ts
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NotificationsService } from './notifications.service';
import { NotificationsController } from './notifications.controller';
import { QueueModule } from '../../common/queue/queue.module';
import { NotificationEmailProcessor } from './notification-email.processor';
import { SmsService } from './sms.service';
import { SmsController } from './sms.controller';
import { PrismaModule } from '../../common/prisma/prisma.module';
import { RealtimeModule } from '../realtime/realtime.module';

@Module({
  imports: [ConfigModule, PrismaModule, QueueModule, RealtimeModule],
  providers: [NotificationsService, NotificationEmailProcessor, SmsService],
  controllers: [NotificationsController, SmsController],
  exports: [NotificationsService, SmsService],
})
export class NotificationsModule {}
