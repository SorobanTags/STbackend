// dto/revenue-report-query.dto.ts — issues #62 and #211: revenue report API
import { IsOptional, IsDateString, IsString, IsIn } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export const REVENUE_GROUP_BY = ['day', 'week', 'month'] as const;
export type RevenueGroupBy = (typeof REVENUE_GROUP_BY)[number];

export class RevenueReportQueryDto {
  @ApiPropertyOptional({ description: 'Start of the reporting period (ISO date). Must be paired with endDate.' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ description: 'End of the reporting period (ISO date). Must be paired with startDate.' })
  @IsOptional()
  @IsDateString()
  endDate?: string;

  @ApiPropertyOptional({ description: 'Scope the report to a single instructor (User id)' })
  @IsOptional()
  @IsString()
  instructorId?: string;

  @ApiPropertyOptional({ description: 'Scope the report to a single course' })
  @IsOptional()
  @IsString()
  courseId?: string;

  @ApiPropertyOptional({ enum: ['json', 'csv'], default: 'json', description: 'Include a ready-to-export CSV string alongside the JSON payload' })
  @IsOptional()
  @IsIn(['json', 'csv'])
  format?: 'json' | 'csv';

  @ApiPropertyOptional({
    enum: REVENUE_GROUP_BY,
    description: 'Add a `series` of totals per day, ISO week (starting Monday) or month, in UTC',
  })
  @IsOptional()
  @IsIn(REVENUE_GROUP_BY as unknown as string[])
  groupBy?: RevenueGroupBy;
}
