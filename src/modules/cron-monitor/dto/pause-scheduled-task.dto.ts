import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class PauseScheduledTaskDto {
  @ApiPropertyOptional({ example: 'Provider outage — resume after 18:00 UTC' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
