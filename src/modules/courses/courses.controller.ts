import {
  Controller, Get, Post, Put, Patch, Delete, Body, Param,
  Query, UseGuards, UseInterceptors, HttpCode, HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { CoursesService, CourseActor } from './courses.service';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { CreateCourseDto } from './dto/create-course.dto';
import { UpdateCourseDto } from './dto/update-course.dto';
import { QueryCoursesDto } from './dto/query-courses.dto';
import { SetPrerequisitesDto } from './dto/set-prerequisites.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard, Roles } from '../../common/guards/roles.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { PublicRateLimit } from '../../common/decorators/public-rate-limit.decorator';
import { CourseStatus, UserRole } from '@prisma/client';
import { Cacheable } from '../../common/cache/cache.decorator';
import { HttpCacheInterceptor } from '../../common/cache/cache.interceptor';

@ApiTags('courses')
@Controller('courses')
export class CoursesController {
  constructor(private readonly coursesService: CoursesService) {}

  // ----------------------------------------------------------
  // PUBLIC ROUTES — no auth needed for browsing
  // ----------------------------------------------------------

  @Get()
  @PublicRateLimit()
  @UseInterceptors(HttpCacheInterceptor)
  @Cacheable('courses:list', 60)
  @ApiOperation({ summary: 'Browse active courses with pagination and filters' })
  findAll(@Query() query: QueryCoursesDto) {
    return this.coursesService.findAll({
      ...query,
      status: CourseStatus.ACTIVE,
    });
  }

  @Get('categories')
  @PublicRateLimit()
  @UseInterceptors(HttpCacheInterceptor)
  @Cacheable('courses:categories', 300)
  @ApiOperation({ summary: 'List all course categories with counts' })
  getCategories() { return this.coursesService.getCategories(); }

  @Get(':id')
  @PublicRateLimit()
  @UseInterceptors(HttpCacheInterceptor)
  @Cacheable('courses:detail', 120)
  @ApiOperation({ summary: 'Get full course detail including modules and lessons' })
  findOne(@Param('id') id: string) { return this.coursesService.findOne(id); }

  @Get(':id/checkout')
  @ApiOperation({ summary: 'Get platform fee + regional tax breakdown for checkout' })
  @ApiQuery({ name: 'region', required: false, description: 'Region code for tax lookup, e.g. NG, US, GB, EU' })
  getCheckoutBreakdown(@Param('id') id: string, @Query('region') region?: string) {
    return this.coursesService.getCheckoutBreakdown(id, region);
  }

  // ----------------------------------------------------------
  // INSTRUCTOR ROUTES
  // ----------------------------------------------------------

  @Post()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.INSTRUCTOR, UserRole.ADMIN)
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Instructor creates a course draft' })
  create(
    @CurrentUser('id') userId: string,
    @CurrentUser('stellarAddress') address: string,
    @CurrentUser('role') role: UserRole,
    @Body() dto: CreateCourseDto,
  ) {
    return this.coursesService.create(userId, address, dto, role);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.INSTRUCTOR, UserRole.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update course details (instructor)' })
  update(
    @Param('id') id: string,
    @CurrentUser() user: CourseActor,
    @Body() dto: UpdateCourseDto,
  ) {
    return this.coursesService.update(id, user, dto);
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.INSTRUCTOR, UserRole.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Soft-delete a course (restorable by an admin)',
    description:
      'Instructors: own DRAFT, PENDING or ARCHIVED courses with no active enrollments. Admins: any course.',
  })
  remove(@Param('id') id: string, @CurrentUser() user: CourseActor) {
    return this.coursesService.remove(id, user);
  }

  @Post(':id/submit')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.INSTRUCTOR)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Submit course for admin review (after on-chain registration)' })
  submitForReview(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Body() body: { txHash?: string },
  ) {
    return this.coursesService.submitForReview(id, userId, body.txHash);
  }

  // ----------------------------------------------------------
  // ADMIN ROUTES
  // ----------------------------------------------------------

  @Get('admin/pending')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List all pending courses awaiting approval with pagination' })
  getPending(@Query() query: QueryCoursesDto) {
    return this.coursesService.findAll({
      ...query,
      status: CourseStatus.PENDING,
    });
  }

  @Get('admin/deleted')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List soft-deleted courses (admin)' })
  findDeleted(@Query() pagination: PaginationQueryDto) {
    return this.coursesService.findDeleted(pagination);
  }

  @Post(':id/restore')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Restore a soft-deleted course (admin)' })
  restore(@Param('id') id: string, @CurrentUser('id') adminId: string) {
    return this.coursesService.restore(id, adminId);
  }

  @Post(':id/approve')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Admin approves a pending course' })
  approve(@Param('id') id: string, @CurrentUser('id') adminId: string) {
    return this.coursesService.approve(id, adminId);
  }

  @Post(':id/reject')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Admin rejects a pending course with feedback' })
  reject(
    @Param('id') id: string,
    @CurrentUser('id') adminId: string,
    @Body() body: { reason: string },
  ) {
    return this.coursesService.reject(id, adminId, body.reason);
  }

  // ----------------------------------------------------------
  // COURSE PREREQUISITES (issue #24)
  // ----------------------------------------------------------

  @Get(':id/prerequisites')
  @ApiOperation({
    summary: 'List the prerequisite courses of a course',
    description: 'Public read — used by catalog cards and enrollment feedback.',
  })
  getPrerequisites(@Param('id') id: string) {
    return this.coursesService.getPrerequisites(id);
  }

  @Put(':id/prerequisites')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.INSTRUCTOR, UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Replace the full prerequisite list of a course',
    description:
      'PUT semantics — the provided array replaces all existing prerequisites ' +
      '(empty array clears them). Rejects self-references and any configuration ' +
      'that would create a circular prerequisite chain (409).',
  })
  setPrerequisites(@Param('id') id: string, @Body() dto: SetPrerequisitesDto) {
    return this.coursesService.setPrerequisites(id, dto);
  }

  @Delete(':id/prerequisites/:prerequisiteId')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.INSTRUCTOR, UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Remove a single prerequisite link from a course' })
  removePrerequisite(
    @Param('id') id: string,
    @Param('prerequisiteId') prerequisiteId: string,
  ) {
    return this.coursesService.removePrerequisite(id, prerequisiteId);
  }
}
