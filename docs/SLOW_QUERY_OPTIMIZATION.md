# Slow Query Optimization Guide

Documentation for database query monitoring and optimization in `STbackend` (Issue #242).

## Slow Query Monitoring

`PrismaService` and `QueryOptimizerService` (`src/common/prisma/query-optimizer.service.ts`) track query execution latency and log warnings whenever a query exceeds `PRISMA_SLOW_QUERY_THRESHOLD_MS` (default: `200` ms).

```env
PRISMA_SLOW_QUERY_THRESHOLD_MS=200
```

## Composite Indexes Added

Migration `20261223000100_optimize_slow_queries` adds targeted composite indexes for the highest-latency queries observed in monitoring:

| Table | Index | Query Pattern Optimized |
| --- | --- | --- |
| `enrollments` | `(courseId, status)` | Active/completed enrollment counts & lists per course |
| `courses` | `(status, category, createdAt DESC)` | Public course catalog filtering & sorting |
| `chain_events` | `(processed, ledger)` | Event poller unprocessed backlog scans |
| `lesson_progress` | `(enrollmentId, completed)` | Course progress percentage calculations |
| `assignment_submissions` | `(studentId, status)` | Student submission status dashboards |

## Optimization Helpers

- **Cursor Pagination**: Use `queryOptimizer.buildCursorPagination({ cursor, limit })` instead of large `OFFSET` queries.
- **Batched Loading**: Use `queryOptimizer.batchLoadByIds(ids, loader, chunkSize)` to eliminate N+1 queries when hydrating relations.
