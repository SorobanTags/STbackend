# Assignment grading (#197)

Assignments can be scored, not just approved or rejected.

## Grading scheme

`PUT /assignments/:id/grading` (course instructor or admin):

| Field | Default | Notes |
|---|---|---|
| `maxScore` | 100 | 1–1000 |
| `passingScore` | 60 | ≤ `maxScore` |
| `rubric` | none | `[{ id, title, description?, maxPoints }]`; points must add up to `maxScore`; `[]` removes it |
| `dueAt` | none | ISO date; `null` clears it |
| `latePenaltyPercent` | 0 | Percent of the earned score deducted per started day late |

Once any submission is graded, `maxScore` and `rubric` are locked so existing
grades stay comparable. `passingScore`, `dueAt` and the penalty can still change.

## Grading a submission

`POST /assignments/submissions/:id/grade`:

- with a rubric: `rubricScores: [{ criterionId, points, comment? }]`, one per
  criterion, each ≤ its `maxPoints`;
- without one: `score` (≤ `maxScore`);
- `feedback` is required.

The late penalty is applied (`score = raw − raw × penalty% × daysLate`, never
below 0). If `score ≥ passingScore` the submission becomes `APPROVED`,
otherwise `REJECTED` (the student can resubmit). The student is notified with
the score.

Like the review flow, the grade only applies to the submission version the
grader loaded. If the student resubmits in between, the request returns `409`.
Changing an existing grade needs a `regradeReason`. Every grade and regrade is
kept in `assignment_grade_events`, readable at
`GET /assignments/submissions/:id/grade-history` by the student, the course
instructor or an admin.

The existing `POST /assignments/submissions/:id/review` (approve/reject without
a score) is unchanged.

## Gradebook

- `GET /assignments/courses/:courseId/gradebook`: every ACTIVE or COMPLETED
  student against every assignment in the course (in module/lesson order), with
  each student's average %, passed count and missing count, plus the class
  average and number of submissions awaiting review.
- `GET /assignments/courses/:courseId/gradebook/export`: the same as CSV (cells
  starting with `= + - @` are prefixed with `'` so spreadsheets don't run them).
- `GET /assignments/courses/:courseId/my-grades`: the student's own grades,
  feedback, rubric breakdown and late penalties.

Averages count graded work only: earned ÷ possible across graded assignments.
