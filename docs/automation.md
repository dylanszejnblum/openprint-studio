# Automation

OpenPrint can run local print jobs on schedules, intervals, webhooks and watched files. Automation
is **disabled by default** and only runs when `automation.enabled` is true in `config.json`. The
daemon polls schedule/interval/file-watch rules once per second and persists run history to
`automation-history.json` next to the config file.

## Config shape

```json
{
  "automation": {
    "enabled": true,
    "rules": [
      {
        "id": "morning-brief",
        "name": "Morning brief",
        "enabled": true,
        "trigger": { "type": "schedule", "time": "07:30" },
        "action": { "type": "print_template", "params": { "template_id": "daily-planner", "params": { "title": "Today" } } },
        "quiet_hours": { "start": "22:00", "end": "07:00" },
        "paper_budget_mm": 1000,
        "rate_limit_per_hour": 4,
        "max_runs": 100
      }
    ]
  }
}
```

Rule fields:

| Field | Description |
| --- | --- |
| `id` | Required for manual/webhook targeting; generated as `rule-N` if omitted. |
| `name` | Optional display name. |
| `enabled` | Defaults to `true`. |
| `trigger` | `{ type, ... }` — see triggers below. |
| `action` | `{ type, params }` — see actions below. |
| `quiet_hours` | `{ start: "HH:MM", end: "HH:MM" }` local time; supports overnight ranges. Manual triggers bypass quiet hours. |
| `paper_budget_mm` | Accumulated `paper_length_mm` from successful runs; when reached, further runs are skipped. |
| `rate_limit_per_hour` | Maximum successful runs per rolling hour. |
| `max_runs` | Maximum successful runs over the rule's lifetime in the daemon process. |

Invalid rules are skipped when the engine loads; `GET /v1/automations` shows the active rules,
run counts and paper usage.

## Triggers

| Type | Fields | Behavior |
| --- | --- | --- |
| `schedule` | `time: "HH:MM"` | Fires once per matching minute (local time). Deduplicated per date+minute. |
| `interval` | `secs: <n>` | The first tick establishes a baseline; fires each time `secs` have elapsed. |
| `webhook` | `id: "<id>"` | Fired by `POST /v1/webhooks/{id}` (matches `trigger.id` or rule `id`). |
| `file_watch` | `path`, `event?: "created" \| "modified"` | Polls file metadata (mtime + size). Fires on first observation of an existing file and whenever mtime/size changes. `event` is recorded; the same change detection fires for both kinds. |
| `manual` | — | Fired by `POST /v1/automations/{id}/trigger`. |

## Actions

`action.type` supports:

| Action | `params` | Behavior |
| --- | --- | --- |
| `print_text` | `{ text, options? }` | Queues a text print job. |
| `print_markdown` | `{ markdown, options? }` | Not explicitly listed in the brief; use `print_file` for markdown files. |
| `print_file` | `{ path, format?, options? }` | Reads a local file and prints using content detection. |
| `print_image` | `{ path, options? }` | Prints an image file. |
| `print_pdf` | `{ path, pages?, mode?, rotate_deg?, zoom?, whitespace_removal?, page_numbers?, separators?, options? }` | Prints a PDF. |
| `print_template` | `{ template_id, params?, options? }` | Renders a built-in template with substitutions. |
| `print_generated` | `{ kind?, seed?, width?, height?, complexity?, density?, style?, count?, options? }` | Deterministic generative content. |
| `render_preview` | `{ text \| markdown \| path \| template_id, options? }` | Renders without printing and records the preview dimensions. |
| `request_approval` | any | Recorded in history as "Approval requested (recorded only; not printed)". No print is sent. |

`options` matches the renderer `RenderOptions`.

## Execution semantics

- When the engine is disabled, `tick`, `watch_tick`, `trigger_webhook` and `trigger_manual` do nothing
  (`trigger_*` return an error).
- A run is checked against quiet hours (except manual), `max_runs`, `paper_budget_mm` and the hourly
  rate limit before execution. Skipped runs are recorded with `success: false` and a reason.
- Successful print actions record `job_id` and add the job's estimated `paper_length_mm` to the
  rule's paper usage. Emulator jobs count toward history and budget just like physical jobs; they are
  simulated.
- Run history entries: `{ timestamp, rule_id, trigger, success, message, job_id?, paper_length_mm }`.
  History is capped at 1000 entries and persisted when a history path is configured (the daemon uses
  `automation-history.json`).
- `ServiceEvent::Automation` events are broadcast for SSE/WebSocket subscribers.

## Approvals

Remote approval (`daemon.require_approval`) is not implemented as a print gate in this build.
`request_approval` actions are recorded only; the document notes this in `GET /v1/automations`.

## Limits and safety

- File/path actions read paths from local config only; the HTTP API cannot add rules at runtime.
- The engine does not run when `automation.enabled` is false (default).
- Webhook requests still require bearer auth or `X-OpenPrint-Webhook-Secret`.
- Default per-process limits (`max_body_bytes`, `max_rows`, `max_paper_mm`) apply to each action's
  rendered job.
