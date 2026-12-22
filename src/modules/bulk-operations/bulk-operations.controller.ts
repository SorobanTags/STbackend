import {
  Controller,
  Post,
  Body,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { BulkOperationsService } from './bulk-operations.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';

@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('bulk')
export class BulkOperationsController {
  constructor(private readonly bulkOpsService: BulkOperationsService) {}

  @Post('create')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Bulk create resources' })
  @ApiBody({
    description: 'Array of resources to create',
    schema: {
      type: 'object',
      properties: {
        resource: {
          type: 'string',
          description: 'Resource type (e.g., "courses", "users")',
        },
        items: {
          type: 'array',
          description: 'Array of resource objects to create',
        },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'Bulk create operation results',
    schema: {
      properties: {
        success: { type: 'number' },
        failed: { type: 'number' },
        errors: { type: 'array' },
      },
    },
  })
  async bulkCreate(
    @Body() payload: { resource: string; items: any[] },
  ) {
    return this.bulkOpsService.create(payload.resource, payload.items);
  }

  @Post('update')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Bulk update resources' })
  @ApiBody({
    description: 'Array of resources to update',
    schema: {
      type: 'object',
      properties: {
        resource: { type: 'string' },
        items: { type: 'array' },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Bulk update operation results' })
  async bulkUpdate(
    @Body() payload: { resource: string; items: any[] },
  ) {
    return this.bulkOpsService.update(payload.resource, payload.items);
  }

  @Post('delete')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Bulk delete resources' })
  @ApiBody({
    description: 'Array of resource IDs to delete',
    schema: {
      type: 'object',
      properties: {
        resource: { type: 'string' },
        ids: { type: 'array', items: { type: 'string' } },
      },
    },
  })
  @ApiResponse({ status: 200, description: 'Bulk delete operation results' })
  async bulkDelete(
    @Body() payload: { resource: string; ids: string[] },
  ) {
    return this.bulkOpsService.delete(payload.resource, payload.ids);
  }
}
