// dto/insights-query.dto.ts — issue #195
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsInt, IsOptional, Matches, Max, Min,
} from 'class-validator';

const EVENT_TYPE = /^[A-Za-z0-9_.]{1,64}$/;
const splitList = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.split(',').map((v) => v.trim()).filter(Boolean) : value;

export class InsightsRangeDto {
  @ApiProperty({ example: '2026-11-01T00:00:00Z' })
  @IsDateString()
  from: string;

  @ApiProperty({ example: '2026-12-01T00:00:00Z' })
  @IsDateString()
  to: string;
}

export const TIMESERIES_INTERVALS = ['hour', 'day', 'week'] as const;
export type TimeseriesInterval = (typeof TIMESERIES_INTERVALS)[number];

export class TimeseriesQueryDto extends InsightsRangeDto {
  @ApiPropertyOptional({ enum: TIMESERIES_INTERVALS, default: 'day' })
  @IsOptional()
  @IsIn(TIMESERIES_INTERVALS as unknown as string[])
  interval?: TimeseriesInterval;

  @ApiPropertyOptional({ description: 'Only count this event type' })
  @IsOptional()
  @Matches(EVENT_TYPE)
  eventType?: string;
}

export class FunnelQueryDto extends InsightsRangeDto {
  @ApiProperty({ example: 'course_view,enrollment_start,lesson_complete', description: '2–6 event types, in order' })
  @Transform(splitList)
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(6)
  @Matches(EVENT_TYPE, { each: true })
  steps: string[];

  @ApiPropertyOptional({ default: 168, description: 'Hours after the first step in which later steps count' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24 * 90)
  windowHours?: number;
}

export class RetentionQueryDto extends InsightsRangeDto {
  @ApiPropertyOptional({ default: 'signup', description: 'Event that puts a user in a weekly cohort (their first one)' })
  @IsOptional()
  @Matches(EVENT_TYPE)
  cohortEvent?: string;

  @ApiPropertyOptional({ default: 'page_view', description: 'Event that counts as coming back' })
  @IsOptional()
  @Matches(EVENT_TYPE)
  returnEvent?: string;

  @ApiPropertyOptional({ default: 8, description: 'Weeks to follow each cohort' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(26)
  periods?: number;
}

export class TopPathsQueryDto extends InsightsRangeDto {
  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ActiveUsersQueryDto {
  @ApiPropertyOptional({ description: 'Day to report on (defaults to now)' })
  @IsOptional()
  @IsDateString()
  asOf?: string;
}

