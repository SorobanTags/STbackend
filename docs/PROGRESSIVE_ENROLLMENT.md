# Progressive enrollment

Issue #209. Code: `src/modules/lessons/drip-schedule.service.ts`.

Three layers control what an enrolled student can open:

1. **Course prerequisites** (#24): enrolling needs the prerequisite courses
   completed. `GET /enrollments/:courseId/check-prerequisites`.
2. **Drip schedule**: lessons unlock over time.
3. **Module completion gating** (#209, new): a module opens only when every
   lesson in all earlier modules (by `position`) is completed.

## Turning it on

`POST /api/v1/lessons/courses/:courseId/drip-schedule` (instructor or admin):

```json
{ "enabled": true, "dripIntervalDays": 1, "requireModuleCompletion": true }
```

`requireModuleCompletion` is left unchanged when omitted, so existing callers
do not switch it off by accident. Default: off.

## Students

`GET /api/v1/lessons/courses/:courseId/progression`:

```json
{ "courseId": "…", "requireModuleCompletion": true, "currentModuleId": "m2",
  "modules": [
    { "moduleId": "m1", "title": "Basics", "position": 1, "totalLessons": 2,
      "completedLessons": 2, "isComplete": true, "isUnlocked": true },
    { "moduleId": "m2", "title": "Seams", "position": 2, "totalLessons": 3,
      "completedLessons": 0, "isComplete": false, "isUnlocked": true },
    { "moduleId": "m3", "title": "Finishing", "position": 3, "totalLessons": 1,
      "completedLessons": 0, "isComplete": false, "isUnlocked": false } ] }
```

`GET /lessons/courses/:courseId/drip-schedule` now also returns
`requireModuleCompletion`, and a `lockedByProgression` flag per lesson.

Opening a lesson in a closed module (`GET /lessons/:id`) returns 403:

```json
{ "error": "Module Locked", "message": "Complete \"Basics\" to unlock this module",
  "blockingModuleId": "m1" }
```

## Rules

- Free preview lessons are always open.
- An instructor drip override for a lesson also lifts its module gate.
- A module with no lessons counts as complete.
- Gating applies on top of the drip schedule: a lesson needs both its unlock
  date and an open module.
