// files.controller.ts — issue #207: queued file uploads
import {
  Body, Controller, Get, HttpCode, HttpStatus, Param, Post, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { FileProcessingService, UPLOAD_SUBFOLDERS } from './file-processing.service';

@ApiTags('uploads')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('uploads/files')
export class FilesController {
  constructor(private readonly files: FileProcessingService) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 100 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        folder: { type: 'string', enum: [...UPLOAD_SUBFOLDERS], default: 'resources' },
      },
    },
  })
  @ApiOperation({
    summary: 'Upload a file for background processing',
    description: 'Returns 202 with a fileId. Poll GET /uploads/files/:id until status is READY (or QUARANTINED / FAILED).',
  })
  upload(
    @UploadedFile() file: Express.Multer.File,
    @Body('folder') folder: string | undefined,
    @CurrentUser('id') userId: string,
  ) {
    return this.files.submit(file, userId, folder || 'resources');
  }

  @Get(':id')
  @ApiOperation({ summary: 'Processing status of one of your uploads, with delivery URLs once READY' })
  status(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @CurrentUser('role') role: UserRole,
  ) {
    return this.files.getStatus(id, userId, role === UserRole.ADMIN);
  }
}
