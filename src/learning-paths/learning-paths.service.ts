import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';

export interface LearningPathPrerequisiteInput {
  pathId: string;
  prerequisitePathId: string;
}

export interface LearningPathPrerequisiteRecord {
  id: string;
  pathId: string;
  prerequisitePathId: string;
}

export interface CourseProgressInput {
  courseId: string;
  userId: string;
  completedLessons: number;
  totalLessons: number;
}

export interface CourseProgressSummary {
  courseId: string;
  completedLessons: number;
  totalLessons: number;
  completionPercentage: number;
  completed: boolean;
}

export interface LearningPathProgressSummary {
  pathId: string;
  userId: string;
  totalCourses: number;
  completedCourses: number;
  totalLessons: number;
  completedLessons: number;
  completionPercentage: number;
  courses: CourseProgressSummary[];
}

/**
 * Validates that a set of prerequisite edges forms a directed acyclic graph.
 * Edges point from a path to the path that must be completed before it.
 */
export function assertAcyclicPrerequisites(
  edges: LearningPathPrerequisiteInput[],
): void {
  const adjacency = new Map<string, string[]>();

  for (const edge of edges) {
    if (edge.pathId === edge.prerequisitePathId) {
      throw new BadRequestException(
        `Circular prerequisite detected: learning path "${edge.pathId}" cannot require itself.`,
      );
    }

    const existing = adjacency.get(edge.pathId);
    if (existing) {
      existing.push(edge.prerequisitePathId);
    } else {
      adjacency.set(edge.pathId, [edge.prerequisitePathId]);
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];

  const visit = (node: string): void => {
    if (visited.has(node)) {
      return;
    }

    if (visiting.has(node)) {
      const cycleStart = stack.indexOf(node);
      const cycle = [...stack.slice(cycleStart), node].join(' -> ');
      throw new BadRequestException(
        `Circular prerequisite detected: ${cycle}. Prerequisites must form an acyclic graph.`,
      );
    }

    visiting.add(node);
    stack.push(node);

    for (const next of adjacency.get(node) ?? []) {
      visit(next);
    }

    stack.pop();
    visiting.delete(node);
    visited.add(node);
  };

  for (const node of adjacency.keys()) {
    visit(node);
  }
}

@Injectable()
export class LearningPathsService {
  private readonly prerequisites: LearningPathPrerequisiteRecord[] = [];
  private readonly courseProgress: CourseProgressInput[] = [];

  async addPrerequisite(
    pathId: string,
    prerequisitePathId: string,
  ): Promise<LearningPathPrerequisiteRecord> {
    const candidateEdges: LearningPathPrerequisiteInput[] = [
      ...this.prerequisites.map(({ pathId: from, prerequisitePathId: to }) => ({
        pathId: from,
        prerequisitePathId: to,
      })),
      { pathId, prerequisitePathId },
    ];

    assertAcyclicPrerequisites(candidateEdges);

    const record: LearningPathPrerequisiteRecord = {
      id: `${pathId}:${prerequisitePathId}`,
      pathId,
      prerequisitePathId,
    };

    this.prerequisites.push(record);
    return record;
  }

  async updatePrerequisites(
    pathId: string,
    prerequisitePathIds: string[],
  ): Promise<LearningPathPrerequisiteRecord[]> {
    const otherEdges: LearningPathPrerequisiteInput[] = this.prerequisites
      .filter((record) => record.pathId !== pathId)
      .map(({ pathId: from, prerequisitePathId: to }) => ({
        pathId: from,
        prerequisitePathId: to,
      }));

    const newEdges: LearningPathPrerequisiteInput[] = prerequisitePathIds.map(
      (prerequisitePathId) => ({ pathId, prerequisitePathId }),
    );

    assertAcyclicPrerequisites([...otherEdges, ...newEdges]);

    for (let i = this.prerequisites.length - 1; i >= 0; i -= 1) {
      if (this.prerequisites[i].pathId === pathId) {
        this.prerequisites.splice(i, 1);
      }
    }

    const records = newEdges.map(({ pathId: from, prerequisitePathId: to }) => ({
      id: `${from}:${to}`,
      pathId: from,
      prerequisitePathId: to,
    }));

    this.prerequisites.push(...records);
    return records;
  }

  async getPrerequisites(pathId: string): Promise<LearningPathPrerequisiteRecord[]> {
    return this.prerequisites.filter((record) => record.pathId === pathId);
  }

  async recordCourseProgress(progress: CourseProgressInput): Promise<void> {
    const existingIndex = this.courseProgress.findIndex(
      (entry) =>
        entry.courseId === progress.courseId && entry.userId === progress.userId,
    );

    if (existingIndex >= 0) {
      this.courseProgress[existingIndex] = { ...progress };
    } else {
      this.courseProgress.push({ ...progress });
    }
  }

  async getProgressSummary(
    pathId: string,
    userId: string,
    requestingUserId: string,
  ): Promise<LearningPathProgressSummary> {
    if (userId !== requestingUserId) {
      throw new ForbiddenException(
        'You can only view your own learning path progress.',
      );
    }

    const courses: CourseProgressSummary[] = this.courseProgress
      .filter((entry) => entry.userId === userId)
      .map((entry) => {
        const totalLessons = Math.max(0, entry.totalLessons);
        const completedLessons = Math.min(
          Math.max(0, entry.completedLessons),
          totalLessons,
        );
        const completionPercentage =
          totalLessons === 0
            ? 0
            : Math.round((completedLessons / totalLessons) * 100);

        return {
          courseId: entry.courseId,
          completedLessons,
          totalLessons,
          completionPercentage,
          completed: totalLessons > 0 && completedLessons >= totalLessons,
        };
      });

    const totalCourses = courses.length;
    const completedCourses = courses.filter((course) => course.completed).length;
    const totalLessons = courses.reduce(
      (sum, course) => sum + course.totalLessons,
      0,
    );
    const completedLessons = courses.reduce(
      (sum, course) => sum + course.completedLessons,
      0,
    );
    const completionPercentage =
      totalLessons === 0
        ? 0
        : Math.round((completedLessons / totalLessons) * 100);

    return {
      pathId,
      userId,
      totalCourses,
      completedCourses,
      totalLessons,
      completedLessons,
      completionPercentage,
      courses,
    };
  }
}
