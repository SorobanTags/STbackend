// analytics-insights.controller.ts — issue #195 (admin only)
import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Roles, RolesGuard } from '../../common/guards/roles.guard';
import { AnalyticsInsightsService } from './analytics-insights.service';
import {
  ActiveUsersQueryDto, FunnelQueryDto, RetentionQueryDto, TimeseriesQueryDto, TopPathsQueryDto,
} from './dto/insights-query.dto';

@ApiTags('analytics')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('analytics/insights')
export class AnalyticsInsightsController {
  constructor(private readonly insights: AnalyticsInsightsService) {}

  @Get('timeseries')
  @ApiOperation({ summary: 'Events and unique users per hour/day/week' })
  timeseries(@Query() q: TimeseriesQueryDto) {
    return this.insights.timeseries(q);
  }

  @Get('active-users')
  @ApiOperation({ summary: 'DAU, WAU, MAU and stickiness (DAU/MAU)' })
  activeUsers(@Query() q: ActiveUsersQueryDto) {
    return this.insights.activeUsers(q.asOf);
  }

  @Get('funnel')
  @ApiOperation({ summary: 'Ordered conversion funnel across 2–6 event types' })
  funnel(@Query() q: FunnelQueryDto) {
    return this.insights.funnel(q);
  }

  @Get('retention')
  @ApiOperation({ summary: 'Weekly cohort retention' })
  retention(@Query() q: RetentionQueryDto) {
    return this.insights.retention(q);
  }

  @Get('top-paths')
  @ApiOperation({ summary: 'Most viewed paths and unique visitors' })
  topPaths(@Query() q: TopPathsQueryDto) {
    return this.insights.topPaths(q);
  }
}
