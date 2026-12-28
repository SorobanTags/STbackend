// assignment-grading.controller.ts — issue #197
import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { Roles, RolesGuard } from '../../common/guards/roles.guard';
import { AssignmentGradingService, GradingActor } from './assignment-grading.service';
import { GradeSubmissionDto, SetGradingSchemeDto } from './dto/grading.dto';

@ApiTags('assignments')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('assignments')
export class AssignmentGradingController {
  constructor(private readonly grading: AssignmentGradingService) {}

  @Put(':id/grading')
  @Roles(UserRole.INSTRUCTOR, UserRole.ADMIN)
  @ApiOperation({ summary: 'Set max/passing score, rubric, due date and late penalty for an assignment' })
  setScheme(@Param('id') id: string, @Body() dto: SetGradingSchemeDto, @CurrentUser() user: GradingActor) {
    return this.grading.setGradingScheme(id, dto, user);
  }

  @Post('submissions/:id/grade')
  @HttpCode(HttpStatus.OK)
  @Roles(UserRole.INSTRUCTOR, UserRole.ADMIN)
  @ApiOperation({ summary: 'Score a submission (overall or by rubric); passing approves it, failing asks for revision' })
  grade(@Param('id') id: string, @Body() dto: GradeSubmissionDto, @CurrentUser() user: GradingActor) {
    return this.grading.grade(id, dto, user);
  }

  @Get('submissions/:id/grade-history')
  @ApiOperation({ summary: 'Every grade and regrade of a submission (the student, course instructor or admin)' })
  history(@Param('id') id: string, @CurrentUser() user: GradingActor) {
    return this.grading.getGradeHistory(id, user);
  }

  @Get('courses/:courseId/gradebook')
  @Roles(UserRole.INSTRUCTOR, UserRole.ADMIN)
  @ApiOperation({ summary: 'Course gradebook: every enrolled student against every assignment' })
  gradebook(@Param('courseId') courseId: string, @CurrentUser() user: GradingActor) {
    return this.grading.getGradebook(courseId, user);
  }

  @Get('courses/:courseId/gradebook/export')
  @Roles(UserRole.INSTRUCTOR, UserRole.ADMIN)
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="gradebook.csv"')
  @ApiOperation({ summary: 'Download the course gradebook as CSV' })
  exportGradebook(@Param('courseId') courseId: string, @CurrentUser() user: GradingActor) {
    return this.grading.exportGradebookCsv(courseId, user);
  }

  @Get('courses/:courseId/my-grades')
  @ApiOperation({ summary: "The current student's grades and average in a course" })
  myGrades(@Param('courseId') courseId: string, @CurrentUser('id') studentId: string) {
    return this.grading.getMyGrades(courseId, studentId);
  }
}
