# Certificate templates

Issue #210. Code: `src/modules/certificates/certificate-templates.*`.
All endpoints are ADMIN only, under `/api/v1/certificate-templates`.

| Method | Path | Purpose |
|---|---|---|
| POST | `/` | Create a draft template |
| GET | `/` | List (filter by `category`, `isActive`; paginated) |
| GET | `/placeholders` | The `{{placeholders}}` text may use, and which fields are interpolated |
| POST | `/preview` | Render an **unsaved** configuration as a PDF; nothing is stored |
| GET | `/active/:category` | The active template for a course category |
| GET | `/:id` | One template |
| PATCH | `/:id` | Update branding, layout or signatures |
| DELETE | `/:id` | Delete a non-active template |
| POST | `/:id/preview` | Render a saved template as a PDF |
| POST | `/:id/duplicate` | Copy any template (active or not) into a new inactive draft; optional `name`, `category` |
| POST | `/:id/activate` | Validate and activate; the previous active template for the category is deactivated |
| POST | `/:id/deactivate` | Deactivate without deleting |
| POST | `/upload` | Validate an uploaded template asset |

## Placeholders

These are replaced when a certificate is rendered:

| Token | Value |
|---|---|
| `{{studentName}}` | Student's full name |
| `{{courseTitle}}` | Course title |
| `{{certificateId}}` | Certificate ID |
| `{{issueDate}}` | Issue date |
| `{{category}}` | Course category |
| `{{organizationName}}` | `branding.organizationName` |

They work in `layout.titleText`, `layout.subtitleText`, `layout.bodyText` and
`branding.footerText`. Spaces inside the braces are allowed (`{{ studentName }}`).

Any other `{{token}}` is rejected with **400** on create, update, draft preview
and activation, and the response lists each one with its field, for example
`layout.bodyText: {{studentNam}}`. Before #210 a typo rendered as an empty
string on every certificate issued from the template.

## Suggested workflow

1. `POST /:id/duplicate` the active template to get an editable draft.
2. `PATCH` the draft and check it with `POST /:id/preview`
   (or iterate on an unsaved config with `POST /preview`).
3. `POST /:id/activate` the draft. The old template is deactivated, not deleted,
   so you can switch back.
