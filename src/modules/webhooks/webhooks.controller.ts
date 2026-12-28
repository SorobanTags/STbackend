import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  HttpCode,
  HttpStatus,
  UseGuards,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import { Request } from 'express';
import { WebhooksService } from './webhooks.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';

@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly webhooksService: WebhooksService) {}

  @Post('subscribe')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Subscribe to webhook events' })
  @ApiBody({
    schema: {
      properties: {
        url: { type: 'string', description: 'Webhook endpoint URL' },
        events: {
          type: 'array',
          items: { type: 'string' },
          description: 'Event types to subscribe to',
        },
      },
    },
  })
  @ApiResponse({
    status: 201,
    schema: {
      properties: {
        id: { type: 'string' },
        url: { type: 'string' },
        events: { type: 'array' },
        secret: { type: 'string' },
      },
    },
  })
  async subscribe(
    @Req() req: Request & { user?: { id: string } },
    @Body() payload: { url: string; events: string[] },
  ) {
    const userId = req.user?.id;
    return this.webhooksService.subscribe(userId, payload.url, payload.events);
  }

  @Get()
  @ApiOperation({ summary: 'List all webhook subscriptions' })
  @ApiResponse({
    status: 200,
    schema: {
      type: 'array',
      items: {
        properties: {
          id: { type: 'string' },
          url: { type: 'string' },
          events: { type: 'array' },
          active: { type: 'boolean' },
        },
      },
    },
  })
  async list(
    @Req() req: Request & { user?: { id: string } },
  ) {
    const userId = req.user?.id;
    return this.webhooksService.listSubscriptions(userId);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a webhook subscription' })
  @ApiResponse({ status: 204, description: 'Subscription deleted' })
  async delete(
    @Req() req: Request & { user?: { id: string } },
    @Param('id') subscriptionId: string,
  ) {
    const userId = req.user?.id;
    await this.webhooksService.deleteSubscription(userId, subscriptionId);
  }
}
