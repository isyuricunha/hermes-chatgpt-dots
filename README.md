# Hermes ChatGPT Dots

Send exact authorized messages to a configured ChatGPT Dot using an authenticated Chromium CDP session. The native Hermes tool supports agent-generated messages and the native CLI supports script-only cron jobs, without a Hermes LLM call.

## Purpose and use cases

Send messages to a pinned ChatGPT Dot without inventing a private API. Support both agent-driven delivery and native script-only cron delivery.

Typical use cases:

- Send an explicitly requested question to a configured Dot.
- Deliver a prewritten scheduled status update without invoking a Hermes model.
- Keep scheduled message delivery separate from interactive agent work.

## Requirements

- Hermes Agent 1.0.0 or a compatible later 1.x release with native plugin CLI registration and profile storage.
- Linux, Node.js 22+, flock, and an authenticated Chromium CDP browser configured via Hermes browser.cdp_url
- Access to ChatGPT Dots in the intended account and workspace

This is UI automation, not an official Dot API. The web interface can change. The plugin does not use private APIs, cookies, hidden endpoints, or approval controls.

## Install and configure

Install the plugin disabled so its Node.js dependencies can be prepared before activation:

```bash
hermes plugins install isyuricunha/hermes-chatgpt-dots --no-enable
```

In the installed `chatgpt-dots` directory under the active Hermes profile's `plugins/` directory, run:

```bash
npm ci --ignore-scripts
hermes plugins enable chatgpt-dots
hermes plugins doctor chatgpt-dots --ci
```

To update a Git-installed plugin, use `hermes plugins update chatgpt-dots`, then run `npm ci --ignore-scripts` again in the installed directory. Disable with `hermes plugins disable chatgpt-dots`.

Bind the destination once by its exact displayed name:

    hermes chatgpt-dots configure --name "Your Dot"
    hermes chatgpt-dots check

Settings and receipts are kept under the native profile-local plugin-data/chatgpt-dots directory. Never commit them. Rebinding a different destination is not automatic.

## Agent tool

Call chatgpt_dots with:

    {"action":"send","request_id":"weekly-summary-2026-12-03","text":"Here is the authorized message."}

Check verifies the configured Dot. Status reads a receipt. Reconcile verifies an uncertain delivery without resending.

## CLI and cron

    hermes chatgpt-dots send --request-id report-2026-12-03 --message-file /path/to/message.txt
    hermes chatgpt-dots status --request-id report-2026-12-03

Alternatively pipe exact UTF-8 text to --stdin. Save a script-only job wrapper under the active profile's scripts directory:

    #!/usr/bin/env bash
    set -euo pipefail
    key="daily-report-$(TZ=America/Sao_Paulo date +%F)"
    exec hermes chatgpt-dots send --request-id "$key" --message-file "$HOME/path/to/message.txt"

Review the message and recipient before scheduling:

    hermes cron create "0 9 * * *" --timezone America/Sao_Paulo --no-agent --script dot-report.sh --name "Daily Dot report" --deliver local

The example uses a daily idempotency key. Choose a stable unique key per intended occurrence for other schedules. Agent-backed cron jobs can call chatgpt_dots instead. No second scheduler is installed.

## Safety and delivery

- The exact pinned URL and displayed Dot name are verified.
- Unknown drafts, attachments, reply contexts, ambiguous editors and suspected credentials are rejected, not overwritten.
- A kernel lock and durable dispatch intent prevent duplicate clicks for the same request key.
- Sent means a matching self-authored message is visible in a fresh authenticated tab. It does not mean the Dot completed a task.
- Never retry an uncertain delivery with a new key. Reconcile using the original key.
- Receipts contain digests, target and delivery metadata, not raw messages or replies.
- The initial limit is 10,000 UTF-16 code units of text. The web service may impose its own limits.
- No downstream actions are approved and no jobs are scheduled automatically.

## Development

Run npm ci --ignore-scripts, npm test, python -B -m unittest discover -s tests -p 'test_*.py', and npm run test:browser after installing the matching Playwright Chromium headless shell. Browser tests intercept all network access.

## Bundled Hermes skill

The plugin registers the read-only skill `chatgpt-dots:sending-dot-messages` when enabled. Hermes exposes it in the skill catalog; load it with `skill_view` when relevant. No separate installation is required.

### Automatic delivery reconciliation

If a send returns an uncertain or unknown delivery outcome, the Python tool and CLI automatically attempt one fresh read-only reconciliation with the original request ID. The total engine budget is 150 seconds (allow additional time for Hermes CLI startup). A verified recovery returns status sent and reconciled=true. If the outcome remains ambiguous, the original uncertain/unknown status is returned. The message is never submitted a second time. Existing cron wrappers do not need to change their message or request ID logic. The check is confirmation of message persistence, not Dot task completion.

## Release automation

After the test jobs pass on `main`, the workflow runs `@semantic-release/core` with locked dependencies under `release/`. Conventional Commits determine the next stable version. A release updates the version stamps and changelog, then verifies the Git tag and GitHub release. CI and documentation changes alone do not require a version bump.

Run `node --test release/manifest.test.mjs` from the checkout root with Node.js 26 to check version handling without publishing. After a release, fast-forward a clean development checkout with `git pull --ff-only`. Update the installed plugin separately with `hermes plugins update chatgpt-dots`.

If publication stops after a version commit, compare the tested commit, changelog, tag, Git notes and GitHub release before retrying. Restore only missing artifacts from the verified release commit. Never move a published tag.
