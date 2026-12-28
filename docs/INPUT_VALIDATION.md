# Input validation (#184)

## Global pipe

Until this change `main.ts` registered no `ValidationPipe`, so no `class-validator`
decorator ran on any route. `src/common/pipes/global-validation.pipe.ts` now applies to
every route:

- `whitelist: true` strips properties the DTO doesn't declare, so a body can't
  mass-assign fields like `status`, `platformFeePercent` or `instructorAddress`;
- `forbidNonWhitelisted: false` means extra fields are dropped, not rejected, so existing
  clients keep working;
- `transform` + `enableImplicitConversion` turn query-string numbers and booleans into
  the DTO's types;
- every failing constraint is reported, not just the first.

## Course creation and updates

| Field | Rule |
|---|---|
| `courseId` | 3–64 chars, letters/digits/`-`/`_`, starts with a letter or digit |
| `title` | 5–120 chars, trimmed, inner whitespace collapsed |
| `description` | ≤ 5000 chars |
| `category` | 2–60 chars |
| `level` | `Beginner` \| `Intermediate` \| `Advanced` (case-insensitive input) |
| `language` | 2–40 chars |
| `thumbnailUrl`, `previewVideoUrl` | `https://` URL or an `/uploads/...` path; `javascript:`, `data:`, `http:` and `..` rejected |
| `price` | USDC amount, 0–100 000, up to 7 decimals (`IsUsdcAmount`) |
| `platformFeePercent` | integer 0–100, **admins only**; instructors always get the default 20 % |

Service-level rules:

- creating a course needs a linked Stellar wallet (`Course.instructorAddress` is a
  required foreign key), which now returns 400 instead of a database error;
- `PATCH /courses/:id` checks the caller owns the course (or is an admin) and copies only
  the fields in `UPDATABLE_COURSE_FIELDS`. Before, any instructor could update any course,
  including its `status`.
