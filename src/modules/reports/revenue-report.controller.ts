// revenue-report.controller.ts — issues #62 and #211: revenue report API
import { Controller, Get, Query, Res, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery, ApiProduces } from '@nestjs/swagger';
import type { Response } from 'express';
import { RevenueReportService } from './revenue-report.service';
import { RevenueReportQueryDto } from './dto/revenue-report-query.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard, Roles } from '../../common/guards/roles.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { UserRole } from '@prisma/client';

const periodQueries = () => (target: object, key: string | symbol, descriptor: PropertyDescriptor) => {
  ApiQuery({ name: 'startDate', required: false, description: 'ISO date — must be paired with endDate' })(target, key, descriptor);
  ApiQuery({ name: 'endDate', required: false, description: 'ISO date — must be paired with startDate' })(target, key, descriptor);
  ApiQuery({ name: 'courseId', required: false })(target, key, descriptor);
  ApiQuery({ name: 'groupBy', required: false, enum: ['day', 'week', 'month'] })(target, key, descriptor);
};

@ApiTags('reports')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('reports/revenue')
export class RevenueReportController {
  constructor(private readonly revenueReportService: RevenueReportService) {}

  @Get()
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Generate platform and per-instructor revenue reports over a period' })
  @periodQueries()
  @ApiQuery({ name: 'instructorId', required: false })
  @ApiQuery({ name: 'format', required: false, enum: ['json', 'csv'] })
  generate(@Query() query: RevenueReportQueryDto) {
    return this.revenueReportService.generate(query);
  }

  @Get('export')
  @Roles(UserRole.ADMIN)
  @ApiOperation({ summary: 'Download the per-course revenue report as a CSV file' })
  @ApiProduces('text/csv')
  @periodQueries()
  @ApiQuery({ name: 'instructorId', required: false })
  async export(@Query() query: RevenueReportQueryDto, @Res() res: Response) {
    const report = await this.revenueReportService.generate({ ...query, format: 'json' });
    this.sendCsv(res, this.revenueReportService.toCsv(report.byCourse), query);
  }

  @Get('me')
  @Roles(UserRole.INSTRUCTOR)
  @ApiOperation({ summary: "The calling instructor's own revenue, refunds and net share, per course" })
  @periodQueries()
  @ApiQuery({ name: 'format', required: false, enum: ['json', 'csv'] })
  mine(@CurrentUser('stellarAddress') address: string, @Query() query: RevenueReportQueryDto) {
    return this.revenueReportService.generateForInstructor(address, query);
  }

  @Get('me/export')
  @Roles(UserRole.INSTRUCTOR)
  @ApiOperation({ summary: "Download the calling instructor's revenue report as a CSV file" })
  @ApiProduces('text/csv')
  @periodQueries()
  async exportMine(
    @CurrentUser('stellarAddress') address: string,
    @Query() query: RevenueReportQueryDto,
    @Res() res: Response,
  ) {
    const report = await this.revenueReportService.generateForInstructor(address, { ...query, format: 'json' });
    this.sendCsv(res, this.revenueReportService.toCsv(report.byCourse), query);
  }

  private sendCsv(res: Response, csv: string, query: RevenueReportQueryDto) {
    const span = query.startDate && query.endDate
      ? `${query.startDate.slice(0, 10)}_${query.endDate.slice(0, 10)}`
      : 'all-time';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="revenue-${span}.csv"`);
    res.send(csv);
  }
}
