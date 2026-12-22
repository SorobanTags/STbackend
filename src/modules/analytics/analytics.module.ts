import { Module } from '@nestjs/common';
import { PrismaModule } from '../../common/prisma/prisma.module';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { AnalyticsInsightsController } from './analytics-insights.controller';
import { AnalyticsInsightsService } from './analytics-insights.service';

@Module({
  imports: [PrismaModule],
  controllers: [AnalyticsController, AnalyticsInsightsController],
  providers: [AnalyticsService, AnalyticsInsightsService],
  exports: [AnalyticsService, AnalyticsInsightsService],
})
export class AnalyticsModule {}
