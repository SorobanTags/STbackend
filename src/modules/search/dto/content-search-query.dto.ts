import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsArray, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { CONTENT_TYPES, ContentType } from '../content-search.service';

export class ContentSearchQueryDto {
  @ApiProperty({ example: 'french seam', description: 'Words, "exact phrases", -excluded, or OR' })
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  q: string;

  @ApiPropertyOptional({ description: 'Comma-separated: lesson,question (default both)' })
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.split(',').map((v) => v.trim()).filter(Boolean) : value))
  @IsArray()
  @IsIn(CONTENT_TYPES as unknown as string[], { each: true })
  type?: ContentType[];

  @ApiPropertyOptional({ description: 'Search inside one course' })
  @IsOptional()
  @IsString()
  courseId?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @ApiPropertyOptional({ default: 20, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;
}
