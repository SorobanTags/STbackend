// dto/create-course.dto.ts — validation tightened in #184
import {
  IsString, IsNotEmpty, IsOptional,
  IsInt, Min, Max, Matches, Length, MaxLength, IsIn,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsUsdcAmount } from '../../../common/validators/monetary.validator';
import { COURSE_LEVELS, COURSE_LIMITS, IsMediaUrl, NormalizeLevel, Trim, TrimEnds } from './course-fields';

export class CreateCourseDto {
  @ApiProperty({
    example: 'COURSE-TAILORING-001',
    description: 'On-chain course id: 3–64 letters, digits, "-" or "_", starting with a letter or digit',
  })
  @Trim()
  @IsString()
  @Matches(COURSE_LIMITS.idPattern, {
    message: 'courseId must be 3–64 letters, digits, "-" or "_", starting with a letter or digit',
  })
  courseId: string;

  @ApiProperty({ example: 'Professional Tailoring from Scratch', minLength: 5, maxLength: 120 })
  @Trim()
  @IsString()
  @Length(COURSE_LIMITS.titleMin, COURSE_LIMITS.titleMax)
  title: string;

  @ApiPropertyOptional({ maxLength: 5000 })
  @TrimEnds()
  @IsOptional()
  @IsString()
  @MaxLength(COURSE_LIMITS.descriptionMax)
  description?: string;

  @ApiProperty({ example: 'Tailoring', description: 'e.g. Tailoring, Makeup, Baking, Photography' })
  @Trim()
  @IsString()
  @IsNotEmpty()
  @Length(COURSE_LIMITS.categoryMin, COURSE_LIMITS.categoryMax)
  category: string;

  @ApiPropertyOptional({ enum: COURSE_LEVELS, default: 'Beginner' })
  @NormalizeLevel()
  @IsOptional()
  @IsIn(COURSE_LEVELS as unknown as string[], { message: `level must be one of: ${COURSE_LEVELS.join(', ')}` })
  level?: string;

  @ApiPropertyOptional({ example: 'English', default: 'English' })
  @Trim()
  @IsOptional()
  @IsString()
  @Length(COURSE_LIMITS.languageMin, COURSE_LIMITS.languageMax)
  language?: string;

  @ApiPropertyOptional({ description: 'https URL or /uploads/ path' })
  @IsOptional()
  @IsMediaUrl()
  thumbnailUrl?: string;

  @ApiPropertyOptional({ description: 'https URL or /uploads/ path' })
  @IsOptional()
  @IsMediaUrl()
  previewVideoUrl?: string;

  @ApiProperty({ example: 50, description: 'Price in USDC (0 for free, up to 7 decimals)' })
  @IsUsdcAmount({ allowZero: true })
  @Min(0)
  @Max(COURSE_LIMITS.priceMax)
  price: number;

  @ApiPropertyOptional({ example: 20, description: 'Admins only; ignored for instructors' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  platformFeePercent?: number;
}
