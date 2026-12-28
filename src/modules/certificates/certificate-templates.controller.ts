import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  Header,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MAX_FILE_SIZE_BYTES } from '../uploads/uploads.service';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiParam, ApiProduces, ApiConsumes } from '@nestjs/swagger';
import { validateFileMimeType } from './mime-validator';
import { UserRole } from '@prisma/client';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Roles, RolesGuard } from '../../common/guards/roles.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { CertificateTemplatesService } from './certificate-templates.service';
import {
  CreateCertificateTemplateDto,
  DuplicateCertificateTemplateDto,
  PreviewCertificateTemplateDto,
  PreviewDraftCertificateTemplateDto,
  QueryCertificateTemplatesDto,
  UpdateCertificateTemplateDto,
} from './dto/certificate-template.dto';

@ApiTags('certificate-templates')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('certificate-templates')
export class CertificateTemplatesController {
  constructor(private readonly templatesService: CertificateTemplatesService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a certificate template (draft until activated)' })
  create(
    @CurrentUser('id') adminId: string,
    @Body() dto: CreateCertificateTemplateDto,
  ) {
    return this.templatesService.create(adminId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List certificate templates, optionally filtered by category or active status' })
  findAll(@Query() query: QueryCertificateTemplatesDto) {
    return this.templatesService.findAll(query);
  }

  @Get('placeholders')
  @ApiOperation({ summary: 'List the {{placeholders}} template text may use and the fields they work in' })
  placeholders() {
    return this.templatesService.listPlaceholders();
  }

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @Header('Content-Type', 'application/pdf')
  @ApiProduces('application/pdf')
  @ApiOperation({
    summary: 'Render a PDF preview of an unsaved template configuration',
    description: 'Nothing is stored. Unknown placeholders are rejected with 400.',
  })
  async previewDraft(@Body() dto: PreviewDraftCertificateTemplateDto) {
    const buffer = await this.templatesService.previewDraft(dto);
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: 'inline; filename="certificate-draft-preview.pdf"',
    });
  }

  @Get('active/:category')
  @ApiOperation({ summary: 'Get the active validated template for a course category' })
  @ApiParam({ name: 'category', example: 'Tailoring' })
  getActive(@Param('category') category: string) {
    return this.templatesService.getActiveTemplateForCategory(category);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a certificate template by ID' })
  findOne(@Param('id') id: string) {
    return this.templatesService.findOne(id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update branding, layout, or signature fields on a template' })
  update(@Param('id') id: string, @Body() dto: UpdateCertificateTemplateDto) {
    return this.templatesService.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a non-active certificate template' })
  remove(@Param('id') id: string) {
    return this.templatesService.remove(id);
  }

  @Post(':id/preview')
  @HttpCode(HttpStatus.OK)
  @Header('Content-Type', 'application/pdf')
  @ApiProduces('application/pdf')
  @ApiOperation({
    summary: 'Render a PDF preview of a template before activation',
    description: 'Draft templates can be previewed. Missing copy uses placeholders.',
  })
  async preview(
    @Param('id') id: string,
    @Body() dto: PreviewCertificateTemplateDto,
  ) {
    const buffer = await this.templatesService.preview(id, dto);
    return new StreamableFile(buffer, {
      type: 'application/pdf',
      disposition: 'inline; filename="certificate-preview.pdf"',
    });
  }

  @Post(':id/duplicate')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Copy a template into a new inactive draft' })
  duplicate(
    @Param('id') id: string,
    @CurrentUser('id') adminId: string,
    @Body() dto: DuplicateCertificateTemplateDto,
  ) {
    return this.templatesService.duplicate(id, adminId, dto);
  }

  @Post(':id/activate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Activate a template for its course category',
    description:
      'Required branding, layout, and signature fields must be present. ' +
      'The previously active template for the same category is deactivated.',
  })
  activate(@Param('id') id: string) {
    return this.templatesService.activate(id);
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Deactivate a template without deleting it' })
  deactivate(@Param('id') id: string) {
    return this.templatesService.deactivate(id);
  }

  @Post('upload')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE_SIZE_BYTES } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload and validate certificate template file' })
  async uploadTemplateFile(@UploadedFile() file: Express.Multer.File) {
    await validateFileMimeType(file.buffer, file.originalname);
    return { message: 'File validated successfully', filename: file.originalname };
  }
}
