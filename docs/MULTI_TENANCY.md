# Multi-Tenant Support

Issue #200 adds tenant isolation to the API so one deployment can serve multiple organizations (for example, separate academies) with scoped data and administration.

## Tenant model and migration

- New `Tenant` Prisma model (`tenants` table): `id`, `name`, unique `slug`, unique optional `domain`, `status` (`ACTIVE` | `SUSPENDED`), `settings` JSON, timestamps.
- New `tenantId` foreign key on core tenant-owned models: `User`, `Course`, `Enrollment`, `Notification`, `CourseReview`, `WishlistItem`, and `LearningPath`.
- Migration: `prisma/migrations/20261222000000_add_multi_tenant_support/migration.sql`.
- `tenantId` is nullable for backwards compatibility with legacy single-tenant rows; all rows created while a tenant context is active automatically receive that tenant id.

## Resolving a tenant

Every request is passed through `TenantMiddleware`, which resolves a tenant in this order:

1. **`X-Tenant-Id` header** — accepts a tenant id (UUID), slug, or custom domain. An unknown explicit value returns `404 Tenant not found`.
2. **Subdomain** — e.g. `acme.example.com` resolves slug `acme`. Configure `TENANT_BASE_DOMAIN=example.com` to restrict subdomain/custom-domain extraction to your root domain; `www`, `api`, and `app` are ignored.
3. **Custom domain** — a hostname that is not a base-domain subdomain is matched against `Tenant.domain`. Unknown inferred hosts fall through without tenant context; suspended tenants always return `403 Tenant is suspended`.

Resolved tenants are attached to the request as `req.tenant` and `req.tenantId`, and all downstream work runs inside an `AsyncLocalStorage` context (`TenantContextService`). Consumers can inject `TenantContextService` or use `@CurrentTenant()` on request handlers.

## Automatic Prisma scoping

`PrismaService` registers a Prisma middleware (`createTenantMiddleware`) that applies the active tenant id to tenant-scoped models:

- Reads/aggregates/updates/deletes: merges `tenantId` into the `where` filter, preserving existing filters.
- `create` / `createMany`: injects `tenantId` into each record, overriding any explicit value.
- `upsert`: scopes `where` and injects `tenantId` into `create`.

When no tenant context is active (legacy single-tenant traffic, startup jobs), queries behave as before. Background jobs that operate per tenant should wrap their work with:

```ts
await tenantContext.run({ tenantId, tenantSlug }, async () => {
  // Prisma queries here are scoped to tenantId
});
```

## Authentication

- `RefreshTokenService` embeds the resolved `tenantId` in access tokens.
- `JwtStrategy` loads the user's `tenantId` and enforces that a non-admin token matches the resolved tenant. Tenant-bound users must send `X-Tenant-Id` or use a tenant host on every authenticated request; missing or mismatched tenant context returns `401`.
- Global `ADMIN` tokens may administer multiple tenants.
- Login/upsert and Google login attach the resolved `tenantId` to newly created users (and backfill legacy rows with no tenant on their first tenant-scoped login).

## Caching

`HttpCacheInterceptor` includes `_tid` in every cache key so public responses are isolated between tenants. Cache invalidation still clears the whole namespace.

## Admin API

All management routes require a JWT with role `ADMIN`.

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/v1/tenants/current` | Returns the tenant resolved for the request; requires tenant context |
| `POST` | `/api/v1/tenants` | Create a tenant (`name`, optional `slug`, `domain`, `settings`) |
| `GET` | `/api/v1/tenants` | Paginated list (`?page=1&limit=20`) |
| `GET` | `/api/v1/tenants/:id` | Get a tenant |
| `PATCH` | `/api/v1/tenants/:id` | Update name/slug/domain/settings |
| `POST` | `/api/v1/tenants/:id/suspend` | Suspend tenant; blocks tenant-scoped requests with `403` |
| `POST` | `/api/v1/tenants/:id/activate` | Re-activate a suspended tenant |

### Example

```bash
# Create tenant
curl -X POST https://api.example.com/api/v1/tenants \
  -H "Authorization: Bearer <admin-token>" \
  -H "Content-Type: application/json" \
  -d '{"name":"Acme Academy","slug":"acme","domain":"academy.example.com"}'

# Tenant-scoped request
curl https://api.example.com/api/v1/courses \
  -H "X-Tenant-Id: acme"

# Or via subdomain
curl https://acme.example.com/api/v1/courses
```

## Notes and current boundaries

- Existing global unique constraints (for example `User.email`, `User.stellarAddress`, `Course.id`, `LearningPath.slug`) remain global; per-tenant duplicate emails/slugs are not yet allowed.
- Prisma middleware scopes direct model operations; nested relation writes should be reviewed and tenant-owned nested records created explicitly under the active context.
- Raw SQL queries bypass Prisma middleware and must include `tenant_id` predicates themselves.
- `TenantGuard` + `@RequireTenant()` are available for handlers that must fail with `400` when no tenant was resolved.
