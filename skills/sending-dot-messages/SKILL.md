---
name: sending-dot-messages
description: Send authorized Dot messages and configure native cron jobs.
---

# Sending ChatGPT Dot messages

Use chatgpt_dots to deliver authorized text to the configured Dot. This is independent of ordinary ChatGPT Project conversations. Sending does not prove the Dot completed a task.

## Interactive delivery

- Call action=check to verify the configured recipient, without sending.
- Call action=send with text and a stable request_id for each intended delivery.
- Send automatically attempts one bounded read-only reconciliation for uncertain or unknown outcomes. If still unresolved, use action=status or reconcile with the same request_id. Never invent a new ID merely to retry.
- Keep text within 10,000 UTF-16 code units. Do not include credentials or bypass approval, identity, draft, or attachment guards.
- The destination is pinned in profile-local settings. Configuration is an explicit operator action through hermes chatgpt-dots configure --name NAME; do not rebind it automatically.

## Fixed-text native cron (no Hermes model)

Confirm the user authorized recipient, exact text, interval, and duration or stopping condition. Use the active profile's scripts directory and a private UTF-8 message file. Reuse the same profile as the configured plugin. For a five-minute interval, a shell wrapper can use a stable key per UTC time slot:

~~~bash
#!/usr/bin/env bash
set -euo pipefail
slot=$(( $(date +%s) / 300 ))
exec hermes chatgpt-dots send --request-id "dot-job-example-$slot" --message-file /absolute/path/to/authorized-message.txt
~~~

Use a distinct stable prefix per job. Replace the example message path and job prefix with the approved values. For other intervals choose keys matching the intended occurrence; retries must retain the original key. Do not automatically retry across time-slot boundaries. Keep message files private and out of Git.

Register the wrapper under the active profile's scripts/ directory, then use the native cron command:

~~~bash
hermes cron create "*/5 * * * *" --no-agent --script dot-job.sh --name "Dot message" --deliver local --catch-up off
~~~

Use the appropriate schedule and timezone. Only create a recurring job when explicitly requested. Prefer a bounded repeat or stopping condition when the task is finite; explain that a five-minute cron can send up to 288 messages/day. It does not inspect whether the Dot is busy. Verify with hermes cron list and, for an authorized test, hermes cron runs JOB_ID plus the exact delivery receipt. Do not duplicate a live cron. Use native cron remove or pause when asked to stop. Never remove unrelated jobs.

## Dynamic cron

When content must be generated each run, use a native agent-backed cron instead of --no-agent. Give it the approved scope and tell it to call chatgpt_dots with a stable occurrence ID. The fixed-text mode avoids Hermes model usage, not necessarily usage by the recipient Dot.

## Troubleshooting

The authenticated browser and gateway must be reachable. If the UI changes or a draft blocks delivery, preserve unknown content. Check existing receipts first. Never automatically approve downstream actions.
