// dto/grading.dto.ts — issue #197
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsDateString, IsInt, IsNumber, IsOptional, IsString,
  Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested,
} from 'class-validator';

export class RubricCriterionDto {
  @ApiProperty({ example: 'stitching' })
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9_-]{0,39}$/, { message: 'criterion id must be 1–40 lowercase letters, digits, "-" or "_"' })
  id: string;

  @ApiProperty({ example: 'Stitch quality' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  title: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @ApiProperty({ example: 40 })
  @IsInt()
  @Min(1)
  @Max(1000)
  maxPoints: number;
}

export class SetGradingSchemeDto {
  @ApiPropertyOptional({ default: 100 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  maxScore?: number;

  @ApiPropertyOptional({ default: 60 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  passingScore?: number;

  @ApiPropertyOptional({ type: [RubricCriterionDto], description: 'Points must add up to maxScore; send [] to remove' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => RubricCriterionDto)
  rubric?: RubricCriterionDto[];

  @ApiPropertyOptional({ description: 'ISO datetime; null clears it', nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  dueAt?: string | null;

  @ApiPropertyOptional({ default: 0, description: 'Percent deducted per started day late' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  latePenaltyPercent?: number;
}

export class RubricScoreDto {
  @ApiProperty()
  @IsString()
  criterionId: string;

  @ApiProperty()
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 2 })
  @Min(0)
  points: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class GradeSubmissionDto {
  @ApiPropertyOptional({ description: 'Overall score; required when the assignment has no rubric' })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false, maxDecimalPlaces: 2 })
  @Min(0)
  score?: number;

  @ApiPropertyOptional({ type: [RubricScoreDto], description: 'One entry per criterion when the assignment has a rubric' })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RubricScoreDto)
  rubricScores?: RubricScoreDto[];

  @ApiProperty({ example: 'Neat seams; hem uneven.' })
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  feedback: string;

  @ApiPropertyOptional({ description: 'Required to change an existing grade' })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  regradeReason?: string;
}
