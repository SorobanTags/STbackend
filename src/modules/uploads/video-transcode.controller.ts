// video-transcode.controller.ts — issue #208: transcode status and provider callbacks
import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Roles, RolesGuard } from '../../common/guards/roles.guard';
import { CdnService } from './cdn.service';
import { TranscodeWebhookDto } from './dto/transcode-webhook.dto';
import { VideoTranscodeService } from './video-transcode.service';

@ApiTags('videos')
@Controller()
export class VideoTranscodeController {
  constructor(
    private readonly transcodeService: VideoTranscodeService,
    private readonly cdnService: CdnService,
  ) {}

  @Get('videos/:videoId/transcode')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.INSTRUCTOR)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Transcode status, progress and output variants for an uploaded video' })
  status(@Param('videoId') videoId: string) {
    return this.transcodeService.getVideoStatus(videoId);
  }

  /**
   * Called by the external transcoding service. The body is HMAC-verified by
   * WebhookSignatureMiddleware with WEBHOOK_SECRET_TRANSCODE (or WEBHOOK_SECRET).
   */
  @Post('webhooks/transcode')
  @HttpCode(HttpStatus.OK)
  @ApiHeader({ name: 'X-Webhook-Signature', description: 'sha256=<hex HMAC of the raw body>' })
  @ApiOperation({ summary: 'Progress / completion callback from the external transcoding service' })
  webhook(@Body() dto: TranscodeWebhookDto) {
    return this.transcodeService.handleWebhook(dto, this.cdnService);
  }
}
