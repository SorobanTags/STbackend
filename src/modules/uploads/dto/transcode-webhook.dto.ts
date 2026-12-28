// dto/transcode-webhook.dto.ts — issue #208: callback from an external transcoding service
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class TranscodeOutputDto {
  @ApiProperty({ example: '720p' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  name: string;

  @ApiProperty({ example: 'https://transcoder.example.com/out/abc-720p.mp4' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  url: string;
}

export class TranscodeWebhookDto {
  @ApiProperty({ description: 'Job id the service returned when the job was submitted' })
  @IsString()
  @IsNotEmpty()
  jobId: string;

  @ApiProperty({ enum: ['processing', 'completed', 'failed'] })
  @IsIn(['processing', 'completed', 'failed'])
  status: 'processing' | 'completed' | 'failed';

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  progress?: number;

  @ApiPropertyOptional({ type: [TranscodeOutputDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TranscodeOutputDto)
  outputs?: TranscodeOutputDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  error?: string;
}
