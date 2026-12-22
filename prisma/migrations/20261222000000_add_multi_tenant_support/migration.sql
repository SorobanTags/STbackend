-- Migration: add_multi_tenant_support
-- Created for: Issue #200 - Multi-tenant support

-- CreateEnum
CREATE TYPE "TenantStatus" AS ENUM ('ACTIVE', 'SUSPENDED');

-- CreateTable
CREATE TABLE "tenants" (
    "id"        TEXT         NOT NULL,
    "name"      TEXT         NOT NULL,
    "slug"      TEXT         NOT NULL,
    "domain"    TEXT,
    "status"    "TenantStatus" NOT NULL DEFAULT 'ACTIVE',
    "settings"  JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenants_slug_key" ON "tenants"("slug");
CREATE UNIQUE INDEX "tenants_domain_key" ON "tenants"("domain");
CREATE INDEX "tenants_status_idx" ON "tenants"("status");

-- Add tenant scope to core multi-tenant models (nullable for legacy rows)
ALTER TABLE "users" ADD COLUMN "tenantId" TEXT;
ALTER TABLE "courses" ADD COLUMN "tenantId" TEXT;
ALTER TABLE "enrollments" ADD COLUMN "tenantId" TEXT;
ALTER TABLE "notifications" ADD COLUMN "tenantId" TEXT;
ALTER TABLE "course_reviews" ADD COLUMN "tenantId" TEXT;
ALTER TABLE "wishlist_items" ADD COLUMN "tenantId" TEXT;
ALTER TABLE "learning_paths" ADD COLUMN "tenantId" TEXT;

-- CreateIndex
CREATE INDEX "users_tenantId_idx" ON "users"("tenantId");
CREATE INDEX "courses_tenantId_idx" ON "courses"("tenantId");
CREATE INDEX "enrollments_tenantId_idx" ON "enrollments"("tenantId");
CREATE INDEX "notifications_tenantId_idx" ON "notifications"("tenantId");
CREATE INDEX "course_reviews_tenantId_idx" ON "course_reviews"("tenantId");
CREATE INDEX "wishlist_items_tenantId_idx" ON "wishlist_items"("tenantId");
CREATE INDEX "learning_paths_tenantId_idx" ON "learning_paths"("tenantId");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "courses" ADD CONSTRAINT "courses_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "course_reviews" ADD CONSTRAINT "course_reviews_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "wishlist_items" ADD CONSTRAINT "wishlist_items_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "learning_paths" ADD CONSTRAINT "learning_paths_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;
