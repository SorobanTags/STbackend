# Course Recommendation API

Three recommendation endpoints are available under `/api/v1/courses`:

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/courses/:id/recommendations` | Public | Related courses for a target course |
| `GET` | `/courses/recommendations/trending` | Public | Most popular active courses |
| `GET` | `/courses/recommendations/personalized` | Bearer JWT | Recommendations for the current student |

All endpoints accept an optional `limit` query parameter, clamped to `1..20` (`20` maximum). Invalid or non-positive values fall back to the endpoint default.

## Related Courses — `GET /courses/:id/recommendations`

1. Finds students enrolled in `:id` and counts which other active courses they are co-enrolled in.
2. Returns the most frequent co-enrollments (`matchReason: "co_enrollment"`).
3. Fills remaining slots with active courses in the same category ranked by rating and enrollment count (`matchReason: "category_fallback"`).

Returns `404 Not Found` when the target course does not exist. Default limit: `5`.

## Trending — `GET /courses/recommendations/trending`

Returns active courses ordered by `totalEnrollments` descending, then `avgRating` descending, then newest first. Supports optional `category` filtering. Each item has `matchReason: "trending"` and `score` equal to its enrollment count. Default limit: `10`.

## Personalized — `GET /courses/recommendations/personalized`

Requires a valid student/instructor/admin JWT. The user ID is taken from the token.

1. Loads the student's enrollments and wishlist items to build weighted category preferences (wishlist categories weigh twice as much as enrolled categories).
2. Queries active courses in those categories, excluding courses already enrolled in.
3. Ranks candidates by category affinity, rating, enrollment popularity, and wishlist match. Results use `matchReason: "wishlist_category"` or `"enrolled_category"`.
4. If fewer than `limit` candidates exist (including brand-new students), fills the remainder with trending active courses using `matchReason: "trending_fallback"`, still excluding enrolled courses.

Example:

```bash
curl -H "Authorization: Bearer <JWT>" \
  "https://api.example.com/api/v1/courses/recommendations/personalized?limit=10"
```
