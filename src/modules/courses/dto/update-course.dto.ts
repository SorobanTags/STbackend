// dto/update-course.dto.ts — same rules as create (#184). Only these fields can
// be changed here: status, fees and ownership have their own flows.
import { IsString, IsOptional, Min, Max, Length, MaxLength, IsIn } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsUsdcAmount } from '../../../common/validators/monetary.validator';
import { COURSE_LEVELS, COURSE_LIMITS, IsMediaUrl, NormalizeLevel, Trim, TrimEnds } from './course-fields';

export class UpdateCourseDto {
  @ApiPropertyOptional({ minLength: 5, maxLength: 120 })
  @Trim() @IsOptional() @IsString() @Length(COURSE_LIMITS.titleMin, COURSE_LIMITS.titleMax)
  title?: string;

  @ApiPropertyOptional({ maxLength: 5000 })
  @TrimEnds() @IsOptional() @IsString() @MaxLength(COURSE_LIMITS.descriptionMax)
  description?: string;

  @ApiPropertyOptional()
  @Trim() @IsOptional() @IsString() @Length(COURSE_LIMITS.categoryMin, COURSE_LIMITS.categoryMax)
  category?: string;

  @ApiPropertyOptional({ enum: COURSE_LEVELS })
  @NormalizeLevel() @IsOptional()
  @IsIn(COURSE_LEVELS as unknown as string[], { message: `level must be one of: ${COURSE_LEVELS.join(', ')}` })
  level?: string;

  @ApiPropertyOptional()
  @Trim() @IsOptional() @IsString() @Length(COURSE_LIMITS.languageMin, COURSE_LIMITS.languageMax)
  language?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsMediaUrl()
  thumbnailUrl?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsMediaUrl()
  previewVideoUrl?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUsdcAmount({ allowZero: true })
  @Min(0) @Max(COURSE_LIMITS.priceMax)
  price?: number;
}

/** Fields UpdateCourseDto may write; the service copies only these. */
export const UPDATABLE_COURSE_FIELDS = [
  'title', 'description', 'category', 'level', 'language', 'thumbnailUrl', 'previewVideoUrl', 'price',
] as const;
