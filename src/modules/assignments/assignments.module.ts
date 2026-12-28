// assignments.module.ts
import { Module } from '@nestjs/common';
import { AssignmentsController } from './assignments.controller';
import { AssignmentsService } from './assignments.service';
import { AssignmentGradingController } from './assignment-grading.controller';
import { AssignmentGradingService } from './assignment-grading.service';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [NotificationsModule],
  controllers: [AssignmentsController, AssignmentGradingController],
  providers: [AssignmentsService, AssignmentGradingService],
  exports: [AssignmentsService, AssignmentGradingService],
})
export class AssignmentsModule {}
