import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiQuery, ApiParam, ApiBearerAuth } from '@nestjs/swagger';
import { RecommendationsService } from './recommendations.service';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';

@ApiTags('course-recommendations')
@Controller('courses')
export class RecommendationsController {
  constructor(private readonly recommendationsService: RecommendationsService) {}

  @Get('recommendations/trending')
  @ApiOperation({
    summary: 'Get trending active courses',
    description:
      'Ranks active courses by enrollment popularity followed by rating. ' +
      'Optionally filter to a single category.',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Number of courses (default 10, max 20)' })
  @ApiQuery({ name: 'category', required: false, description: 'Optional category filter' })
  getTrending(
    @Query('limit') limit?: number,
    @Query('category') category?: string,
  ) {
    return this.recommendationsService.getTrendingCourses(
      limit ? Number(limit) : 10,
      category,
    );
  }

  @Get('recommendations/personalized')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Get personalized course recommendations for the authenticated student',
    description:
      'Ranks active courses by the categories of the student’s enrollments and wishlist, ' +
      'excludes courses the student is already enrolled in, and fills remaining slots with trending courses.',
  })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Number of courses (default 10, max 20)' })
  getPersonalized(
    @CurrentUser('id') studentId: string,
    @Query('limit') limit?: number,
  ) {
    return this.recommendationsService.getPersonalizedRecommendations(
      studentId,
      limit ? Number(limit) : 10,
    );
  }

  @Get(':id/recommendations')
  @ApiOperation({ summary: 'Get related course recommendations based on co-enrollment and category' })
  @ApiParam({ name: 'id', description: 'Target course ID' })
  @ApiQuery({ name: 'limit', required: false, type: Number, description: 'Number of recommendations (default 5, max 20)' })
  getRecommendations(
    @Param('id') courseId: string,
    @Query('limit') limit?: number,
  ) {
    return this.recommendationsService.getRecommendations(
      courseId,
      limit ? Number(limit) : 5,
    );
  }
}
