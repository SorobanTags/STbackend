import { GUARDS_METADATA } from '@nestjs/common/constants';
import { RecommendationsController } from './recommendations.controller';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';

describe('RecommendationsController', () => {
  let controller: RecommendationsController;
  const service = {
    getRecommendations: jest.fn(),
    getTrendingCourses: jest.fn(),
    getPersonalizedRecommendations: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new RecommendationsController(service as any);
  });

  it('delegates related recommendations with default and custom limits', () => {
    controller.getRecommendations('course-1');
    controller.getRecommendations('course-1', 8);
    expect(service.getRecommendations).toHaveBeenNthCalledWith(1, 'course-1', 5);
    expect(service.getRecommendations).toHaveBeenNthCalledWith(2, 'course-1', 8);
  });

  it('delegates trending requests with optional category', () => {
    controller.getTrending(12, 'Baking');
    expect(service.getTrendingCourses).toHaveBeenCalledWith(12, 'Baking');
  });

  it('defaults trending limit to 10', () => {
    controller.getTrending();
    expect(service.getTrendingCourses).toHaveBeenCalledWith(10, undefined);
  });

  it('passes the authenticated user to personalized recommendations', () => {
    controller.getPersonalized('student-1', 7);
    expect(service.getPersonalizedRecommendations).toHaveBeenCalledWith('student-1', 7);
  });

  it('protects personalized recommendations with JwtAuthGuard', () => {
    const guards = Reflect.getMetadata(
      GUARDS_METADATA,
      RecommendationsController.prototype.getPersonalized,
    );
    expect(guards).toEqual([JwtAuthGuard]);
    expect(
      Reflect.getMetadata(
        GUARDS_METADATA,
        RecommendationsController.prototype.getTrending,
      ),
    ).toBeUndefined();
  });
});
