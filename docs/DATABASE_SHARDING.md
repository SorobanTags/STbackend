# Database Sharding Strategy

This document describes the horizontal database sharding architecture for `STbackend` (Issue #244).

## Overview

`ShardingModule` (`src/common/prisma/sharding/`) provides application-level horizontal sharding on top of Prisma and PostgreSQL while remaining 100% backwards-compatible with single-database deployments when `DB_SHARDING_ENABLED` is `false` (default).

## Routing Strategies

| Strategy | Env Value | Best For |
| --- | --- | --- |
| Consistent Hashing | `hash` | Even distribution across shards by `studentId` or `courseId` with minimal key movement when adding shards |
| Range Partitioning | `range` | Time-ordered or lexicographical key ranges |
| Tenant Pinning | `tenant` | Isolating high-volume enterprise tenants on dedicated shards with hash fallback |

## Configuration

```env
DB_SHARDING_ENABLED=true
DB_SHARD_STRATEGY=hash
DB_SHARD_VIRTUAL_NODES=128
DB_SHARD_URLS="shard-0=postgresql://user:pass@db0:5432/stbackend,shard-1=postgresql://user:pass@db1:5432/stbackend"
```

## Usage

Inject `ShardManagerService` to execute targeted or scatter-gather queries:

```ts
// Targeted query on the shard owning studentId
const enrollments = await this.shardManager.executeOnShard(
  studentId,
  (prisma) => prisma.enrollment.findMany({ where: { studentId } }),
);

// Scatter-gather across all shards
const counts = await this.shardManager.executeScatterGather(
  (prisma) => prisma.enrollment.count(),
);
```

## Health Checks & Connection Pooling

Each shard lazily instantiates its own `PrismaClient` using `configuredDatabaseUrl()` so `PRISMA_CONNECTION_LIMIT` and `PRISMA_POOL_TIMEOUT_SECONDS` apply uniformly per shard. `ShardManagerService.checkHealth()` runs `SELECT 1` across all shards in parallel.
