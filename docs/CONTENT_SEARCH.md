# Content search

Issue #206. Code: `src/modules/search/content-search.service.ts`.

`GET /api/v1/search` (Meilisearch) finds **courses**.
`GET /api/v1/search/content` searches **inside** published courses: lesson
titles, descriptions and bodies, and Q&A questions.

## Request

| Param | Notes |
|---|---|
| `q` | 2–200 chars. Web-search syntax: `french seam`, `"bias tape"`, `seam -french`, `seam or hem` |
| `type` | `lesson`, `question`, or both comma-separated (default both) |
| `courseId` | Only search one course |
| `page`, `limit` | `limit` defaults to 20, max 50 |

## Response

```json
{ "query": "seam", "types": ["lesson", "question"], "page": 1, "limit": 20,
  "total": 3, "totalPages": 1,
  "hits": [{ "type": "lesson", "id": "…", "title": "French seams",
             "snippet": "… a clean <mark>seam</mark> on sheer fabric …",
             "courseId": "…", "courseTitle": "Tailoring 101", "lessonId": "…",
             "rank": 0.42 }] }
```

- Only `ACTIVE` courses are searched.
- Ranking: title matches weigh most, then description, then body
  (`ts_rank_cd` with weights A/B/C).
- **Paid lesson bodies are searched but never quoted.** A paid lesson's snippet
  is built from its title and description; only free preview lessons quote their
  body. Search can't be used to read paid content.
- Snippets are HTML-escaped; only the `<mark>` tags are markup.

## Implementation

PostgreSQL full-text search (`english` config, `websearch_to_tsquery`), so it
needs no extra service and is never stale. The migration
`20261222010000_content_search_and_scheduled_tasks` adds GIN expression indexes
on `lessons` and `questions` that match the queries' `WHERE` clauses exactly;
change both together.
