# Database Schema

PostgreSQL schema managed with **Prisma** (`prisma/schema.prisma`, 110 `model`/`enum` blocks, 1 datasource,
client generator `prisma-client-js`). Migrations live in `prisma/migrations/` and are the source of
truth for deployed databases; `schema.prisma` must always match them (CI runs a drift check).

Related: [SOFT_DELETE_CONVENTION.md](SOFT_DELETE_CONVENTION.md), [EVENT_POLLER.md](EVENT_POLLER.md),
[DATABASE_BACKUP_VERIFICATION.md](DATABASE_BACKUP_VERIFICATION.md), [DEPLOYMENT.md](DEPLOYMENT.md).

## 1. Conventions

- **Table names** are snake_case plural via `@@map` (for example model `Course` maps to `courses`); columns keep the
  Prisma camelCase names (quote them in raw SQL: `"lastProcessedLedger"`).
- **Primary keys** are `String` ids. Most use `@default(uuid())`. Two are **on-chain identifiers supplied by the
  application** (no default): `Course.id` (the contract `course_id`) and `Certificate.id` (`certificate_id`).
- **Timestamps:** `createdAt DateTime @default(now())`, `updatedAt DateTime @updatedAt` on mutable rows.
- **Money** is `Decimal` (USDC, human-readable units); never floats.
- **Enums** are native PostgreSQL enums (list in section 4).
- **Stellar identity:** `User.stellarAddress` is nullable and unique. Several tables reference a user by
  address rather than id (for example `Course.instructorAddress` has a foreign key to
  `User.stellarAddress`), so instructors need a wallet address to own courses.
- **Deletes:** 25 relations use `onDelete: Cascade` (child rows follow their parent, for example lesson
  progress, tags on a course, sessions and OTPs of a user). All other foreign keys use the Prisma default
  (`RESTRICT`), so referenced users/courses/enrollments cannot be hard-deleted while financial or audit rows
  point at them. Soft-delete rules for restorable data: [SOFT_DELETE_CONVENTION.md](SOFT_DELETE_CONVENTION.md).

## 2. Entities by domain

Unique/index columns are listed as declared in the schema (`@unique`, `@@unique`, `@@index`).

### Identity and sessions
| Table | Purpose | Keys / constraints |
|---|---|---|
| `users` | Accounts for students, instructors, admins; ban/suspend state; phone verification; 2FA fields | unique `stellarAddress`, `googleId`, `email` |
| `refresh_tokens` | Hashed refresh tokens with rotation families | unique `tokenHash`; index `familyId`, `userId` |
| `sessions` | Active login sessions (by JWT id) | unique `jti`; index `userId` |
| `phone_otp` | Phone verification codes | index `userId`, `phoneNumber`, `expiresAt`, `isUsed` |

### Catalog and learning content
| Table | Purpose | Keys / constraints |
|---|---|---|
| `courses` | Course catalog, status, totals, on-chain tx | PK on-chain id; FK `instructorAddress` to `users.stellarAddress` |
| `course_modules`, `lessons` | Course structure (course -> module -> lesson) | FK chain |
| `course_prerequisites` | Course requires course | unique `(courseId, prerequisiteId)`; index both |
| `course_tags`, `tags` | Tagging | unique `tags.name`; unique `(courseId, tagId)` |
| `learning_paths`, `learning_path_courses` | Curated ordered paths | unique `slug`; unique `(pathId, courseId)` and `(pathId, position)` |
| `course_drafts` | Autosaved instructor drafts | index `instructorId`, `courseId`, `lastSavedAt` |
| `course_search_terms` | Search term popularity for autocomplete | unique `term`; index `searchCount`, `lastSearchedAt` |
| `course_drip_configs`, `lesson_drip_configs`, `enrollment_lesson_unlocks` | Drip-release schedule and per-enrollment unlocks | unique `courseId` / `lessonId`; unique `(enrollmentId, lessonId)`; index `unlockAt` |
| `bundles`, `bundle_courses`, `bundle_enrollments` | Course bundles | unique `(bundleId, courseId)`, `(bundleId, studentId)` |
| `wishlist_items` | Student wishlist | unique `(studentId, courseId)` |
| `course_reviews` | One review per student per course | unique `(courseId, studentId)` |
| `course_backups`, `course_restore_jobs` | Backup versions and restore jobs | unique `(courseId, version)`; index `status`, `scheduledFor` |

### Enrollment, progress, assessment
| Table | Purpose | Keys / constraints |
|---|---|---|
| `enrollments` | Student in course; amount paid, progress, tx | unique `(studentId, courseId)`; index `(studentId, enrolledAt)` |
| `lesson_progress` | Per-lesson completion | unique `(enrollmentId, lessonId)` |
| `quiz_questions`, `quiz_attempts`, `quiz_sessions` | Quizzes and timed sessions | index `lessonId`, `(lessonId, studentId)`, `(status, expiresAt)` |
| `assignments`, `assignment_submissions` | Assignments (one per lesson) and submissions | unique `lessonId`; unique `(assignmentId, studentId)`; index `status` |
| `exams`, `exam_attempts` | Final exam (one per course) | unique `courseId`; index `(examId, studentId)` |
| `questions`, `answers`, `discussion_comments` | Lesson Q&A and discussions | index `lessonId`, `questionId`, `discussionId`, `authorId` |
| `live_sessions` | Scheduled live classes | index `courseId`, `instructorAddress`, `(scheduledAt, status)` |

### Certificates and blockchain
| Table | Purpose | Keys / constraints |
|---|---|---|
| `certificates` | Issued/revoked certificates, PDF reference, fraud hold | PK on-chain id; index `revokedById` |
| `certificate_shares` | Public share tokens | unique `certificateId` (one-to-one), unique `token`; cascade |
| `certificate_templates` | Templates per category | index `category`, `(category, isActive)` |
| `chain_events` | Raw contract events | index `courseId`, `eventName`, `processed`. **No unique key** on `(txHash, eventName)` |
| `event_poller_checkpoints` | Poller progress (single row) | unique `key` (`stellar-event-poller`) |

### Payments, billing, referrals
| Table | Purpose | Keys / constraints |
|---|---|---|
| `refunds` | Refund requests | index `enrollmentId`, `studentId`, `status` |
| `invoices` | One invoice per enrollment | unique `invoiceNumber`, unique `enrollmentId` |
| `tax_rates` | Tax by region | unique `region` |
| `coupons`, `coupon_redemptions` | Discounts and redemptions | unique `code`; unique `(couponId, userId, courseId)` |
| `payout_schedules`, `payouts` | Instructor payouts | unique `instructorId`; unique `idempotencyKey`; index `instructorId`, `status` |
| `referral_codes`, `referrals`, `referral_rewards`, `referral_reward_rules` | Referral program | unique `userId`, `code`, `referredUserId`, `enrollmentId`; index `(beneficiaryId, status)` |
| `enrollment_fraud_flags` | Fraud review per enrollment | unique `enrollmentId`; index `studentId`, `status`, `riskLevel` |

### Trust, moderation, compliance
| Table | Purpose | Keys / constraints |
|---|---|---|
| `kyc_submissions` | Instructor KYC | index `instructorId`, `status` |
| `disputes` | Enrollment/payment disputes | index `filedById`, `status` |
| `abuse_reports` | Reported content/users | index `(targetType, targetId)`, `status`, `reporterId` |
| `admin_audit_logs` | Admin action trail | index `actorId`, `action`, `(targetType, targetId)`, `createdAt`, `(actorId, createdAt)` |
| `data_export_jobs` | GDPR-style data exports | index `userId`, `status`, `expiresAt` |

### Engagement and notifications
| Table | Purpose | Keys / constraints |
|---|---|---|
| `notifications` | In-app notifications | index `userId`, `read` |
| `notification_preferences`, `notification_digest_preferences` | Per-type and digest settings | unique `(userId, type)`; unique `userId` |
| `notification_device_tokens` | Push tokens | unique `token`; index `userId`, `isActive` |
| `sms_messages` | SMS log and delivery status | unique `providerMessageId`; index `userId`, `status` |
| `user_points`, `points_awards`, `badges`, `student_badges`, `leaderboard_snapshots` | Gamification | unique `userId`; unique `(userId, activityType, awardedDate)`; unique `code`; unique `(studentId, badgeId)` |

### Operations
| Table | Purpose | Keys / constraints |
|---|---|---|
| `analytics_events` | Frontend/backend telemetry | index `eventType`, `userId`, `occurredAt`, `(eventType, occurredAt)` |
| `feature_flags` | Runtime flags | unique `key` |
| `cron_job_runs` | Scheduled-job history | index `jobName`, `startedAt`, `status` |

## 3. Core relationships

```
User 1─* Course (instructor, via stellarAddress)      Course 1─* CourseModule 1─* Lesson
User 1─* Enrollment *─1 Course                         Enrollment 1─* LessonProgress *─1 Lesson
Enrollment 1─1 Invoice        Enrollment 1─* Refund    Enrollment 1─0..1 EnrollmentFraudFlag
Course  1─* Certificate *─1 User (student)             Certificate 1─0..1 CertificateShare
Course  1─* ChainEvent (optional course)               Lesson 1─0..1 Assignment 1─* AssignmentSubmission
Course  1─0..1 Exam 1─* ExamAttempt                    Referral *─1 ReferralCode; Referral 1─* ReferralReward
User 1─* Notification / Session / RefreshToken / PhoneOtp / DataExportJob (cascade)
```

## 4. Enums

`UserRole` (STUDENT, INSTRUCTOR, ADMIN) · `CourseStatus` (DRAFT, PENDING, ACTIVE, PAUSED, ARCHIVED) ·
`EnrollmentStatus` (ACTIVE, COMPLETED, REFUNDED) · `LessonType` · `QuestionType` · `AssignmentStatus` ·
`NotificationType` (25 values) · `RefundStatus` · `DiscountType` · `DisputeStatus` · `DisputeReferenceType` ·
`KycStatus` · `KycDocumentType` · `PayoutStatus` · `PayoutFrequency` · `LiveSessionStatus` · `Report*`
(target type, category, severity, status) · `FraudRiskLevel` · `FraudFlagStatus` · `Referral*` · `QuizSessionStatus` ·
`Sms*` · `PointsActivityType` · `BadgeRequirementType` · `AuditAction` · `AuditTargetType` · `CourseRestoreStatus` ·
`CourseBackupStatus` · `LearningPathStatus` · `DataExportJobStatus` · `CronJobStatus`. Adding a value is a
migration (`ALTER TYPE ... ADD VALUE`); removing one requires a data migration first.

## 5. Constraints worth knowing

- One enrollment per `(student, course)`; one review per `(course, student)`; one invoice per enrollment;
  one points award per user/activity/day; one payout per `idempotencyKey`.
- Natural-key uniqueness: user email/Google id/Stellar address, coupon code, tag name, learning-path slug,
  referral code, feature-flag key, tax-rate region, invoice number.
- `chain_events` is append-only and not deduplicated, so replaying the poller creates duplicate rows (see
  [EVENT_POLLER.md](EVENT_POLLER.md)).
- Value ranges such as `Enrollment.progressPercent` (0-100) and `Course.platformFeePercent` are not enforced by
  database `CHECK` constraints; validate them in the application.

## 6. Indexing guidance

Indexes in the schema cover foreign keys used for listing (`studentId`, `courseId`, `userId`), status filters
(`status`, `processed`, `isActive`), time-ordered scans (`createdAt`, `occurredAt`, `startedAt`) and composite
patterns (`(studentId, enrolledAt)`, `(eventType, occurredAt)`). The `20261021000000_scalability_audit_indexes_snapshots`
migration added indexes found by the scalability audit ([scalability-audit-175-176-177-181.md](scalability-audit-175-176-177-181.md)).
Before adding an index, check an `EXPLAIN` on production-sized data and prefer composite indexes that match the
query's filter and sort. Note that `Course` itself has **no secondary indexes** declared in the schema; if
catalog filtering by `status`/`category` becomes slow, that is the first place to look.

## 7. Migrations

- Folder name: `YYYYMMDDHHMMSS_description/migration.sql`; provider locked to PostgreSQL (`migration_lock.toml`).
- Create: edit `schema.prisma`, then `npx prisma migrate dev --name <description>` locally; commit both the schema
  and the generated SQL.
- Deploy: `npx prisma migrate deploy` (never `migrate dev` or `db push` in production).
- CI applies all migrations to an empty database and runs `prisma migrate diff` against `schema.prisma`; a mismatch
  fails the build.
- Write migrations to be backward compatible with the previous app version (expand, then contract) because Prisma
  provides no down migrations; rollback means restoring a backup ([DEPLOYMENT.md](DEPLOYMENT.md#6-rollback)).
- Several migrations share a timestamp prefix (for example `20260827000000_*`); they apply in lexicographic folder
  order, so keep new names unique.
- History is grouped roughly as: search terms, notifications, ban/suspend, analytics, course restore (Jul 2026);
  tags, Google auth, learning paths, certificate templates, event-poller checkpoint, feature flags, refresh tokens,
  phone OTP, shares, sessions, 2FA, wishlist (Aug-Sep 2026); data exports, gamification, tax rates, certificate
  revocation and fraud hold, quiz/referral/payout gates, scalability indexes, payout idempotency (Sep-Nov 2026).

## 8. Common queries

```sql
-- poller position
SELECT "lastProcessedLedger", "lastPolledAt", "consecutiveWriteFailures"
FROM event_poller_checkpoints WHERE "key" = 'stellar-event-poller';

-- unprocessed / unknown chain events
SELECT "eventName", count(*) FROM chain_events GROUP BY 1 ORDER BY 2 DESC;

-- failing scheduled jobs in the last day
SELECT "jobName", status, count(*) FROM cron_job_runs
WHERE "startedAt" > now() - interval '1 day' GROUP BY 1, 2;
```
