# Pagination (#185)

Every list endpoint takes `?page=` (default 1) and `?limit=` (default 20, max 100) and
returns:

```json
{
  "data": [ ... ],
  "meta": { "total": 41, "page": 2, "limit": 20, "pageCount": 3, "totalPages": 3, "hasNextPage": true }
}
```

Out-of-range values are clamped (page < 1 → 1, limit > 100 → 100) rather than rejected.

## Helpers

`src/common/dto/paginated.ts`:

- `paginate(this.prisma.model, { where, orderBy, include | select }, query)` runs
  `findMany` and `count` in parallel and builds the envelope;
- `paginationArgs(query)` gives `{ page, limit, skip, take }` for hand-written queries;
- `paginated(data, total, page, limit)` wraps results you already have.

Controllers take `@Query() pagination: PaginationQueryDto` and pass it through.

## Endpoints converted in this change

These returned every row before:

| Endpoint | Service method |
|---|---|
| `GET /assignments/my/submissions` | `AssignmentsService.findSubmissionsByStudent` |
| `GET /discussions/comments/discussion/:discussionId` | `CommentModerationService.findCommentsForDiscussion` |
| `GET /discussions/moderation/flagged` | `CommentModerationService.findFlaggedComments` |
| `GET /kyc/my` | `KycService.findMySubmissions` |
| `GET /exams/:id/history` | `ExamsService.getAttemptHistory` |
| `GET /quizzes/lessons/:lessonId/attempts/history` | `QuizAttemptsService.getAttemptHistory` |
| `GET /privacy/data-exports` | `DataExportService.listMyExports` |
| `GET /live-sessions/upcoming` | `LiveSessionsService.getUpcomingSessions` |
| `GET /courses/admin/deleted` (new) | `CoursesService.findDeleted` |

**Breaking for clients:** these endpoints now return `{ data, meta }` instead of a bare
array.
