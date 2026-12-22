# Learning Path Management API

Learning paths are ordered collections of active courses curated by administrators. They support draft/published lifecycle management, prerequisite validation, and per-student progress tracking.

## Authentication & Roles

| Endpoint | Roles |
| --- | --- |
| `POST /learning-paths` | ADMIN |
| `PUT /learning-paths/:id/courses` | ADMIN |
| `PATCH /learning-paths/:id` | ADMIN |
| `DELETE /learning-paths/:id` | ADMIN |
| `POST /learning-paths/:id/publish` | ADMIN |
| `POST /learning-paths/:id/unpublish` | ADMIN |
| `POST /learning-paths/:id/archive` | ADMIN |
| `POST /learning-paths/:id/restore` | ADMIN |
| `GET /learning-paths` | ADMIN, INSTRUCTOR, STUDENT |
| `GET /learning-paths/:id` | ADMIN, INSTRUCTOR, STUDENT |
| `GET /learning-paths/:id/progress` | ADMIN, INSTRUCTOR, STUDENT |

All endpoints require an `Authorization: Bearer <JWT>` header.

## Lifecycle

```
DRAFT ──publish──▶ PUBLISHED ──unpublish──▶ DRAFT
  │                    │
  └────archive─────────┴──▶ ARCHIVED ──restore──▶ DRAFT
```

- **Publish** requires at least two courses and re-validates prerequisite ordering.
- **Unpublish** returns a published path to `DRAFT` and clears `publishedAt`.
- **Archive** retires a path from all student listings and clears `publishedAt`. Archived paths are immutable and cannot be published until restored.
- **Restore** returns an archived path to `DRAFT`.
- **Delete** permanently removes the path and its course associations.

## Visibility

- Admins can list and read paths in every status, and can filter with `?status=DRAFT|PUBLISHED|ARCHIVED`.
- Students and instructors only see `PUBLISHED` paths. Requests for `DRAFT` or `ARCHIVED` paths return `404 Not Found`; path creators retain access to their own drafts.

## Curriculum and Prerequisite Ordering

`PUT /learning-paths/:id/courses` replaces the entire ordered curriculum. Every course must exist and be `ACTIVE`. Duplicate IDs are collapsed keeping the first occurrence. If a path course declares another path course as a prerequisite, the prerequisite must appear earlier in the array; otherwise the request fails with `400 Bad Request`.

## Student Progress

`GET /learning-paths/:id/progress` returns each course's enrollment state, completion status, progress percentage, and `missingPrerequisiteIds`. Only prerequisites that belong to the path are reported as missing; external prerequisite courses are evaluated by the normal course enrollment flow. The response also includes aggregate completion statistics and `nextAvailableCourseId`.
