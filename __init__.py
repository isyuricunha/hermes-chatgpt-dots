"""ChatGPT Dot delivery over an authenticated Chromium."""
from __future__ import annotations
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
from typing import Any

ROOT = Path(__file__).resolve().parent
NAME = "chatgpt-dots"
ENGINE_TIMEOUT_SECONDS = 115
DELIVERY_BUDGET_SECONDS = 150
MIN_RECONCILE_SECONDS = 15

ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,119}\Z")
SCHEMA = {
    "name": "chatgpt_dots",
    "description": (
        "Send exact authorized text to the configured ChatGPT Dot using the authenticated browser. "
        "Only send under the user's authorization or approved schedule. Use a stable unique request_id per delivery. "
        "Send automatically attempts bounded read-only reconciliation when its outcome is uncertain or unknown. "
        "If unresolved, use status or reconcile with the SAME request_id, never blindly resend. "
        "Sent verifies the persisted message, not the Dot's task completion. Never bypass Dot approvals. "
        "Check verifies the recipient without sending."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "action": {"type": "string", "enum": ["send", "status", "reconcile", "check"]},
            "request_id": {"type": "string", "description": "Stable unique delivery ID (1-120 ASCII letters, digits, . _ : -)."},
            "text": {"type": "string", "description": "Exact authorized message, up to 10000 UTF-16 code units."}
        },
        "required": ["action"],
        "additionalProperties": False
    }
}

def error(message, request_id=None, status="error"):
    result = {"success": False, "status": status, "error": message}
    if request_id:
        result["request_id"] = request_id
    return result

def validate(args, configure=False):
    if not isinstance(args, dict):
        raise ValueError("Arguments must be an object")
    action = args.get("action")
    if configure and action == "configure":
        if set(args) != {"action", "name"} or not isinstance(args["name"], str) or not 1 <= len(args["name"].strip()) <= 100:
            raise ValueError("Configure requires exact Dot name")
        return
    fields = {"send": {"action", "request_id", "text"}, "status": {"action", "request_id"},
              "reconcile": {"action", "request_id"}, "check": {"action"}}
    if not isinstance(action, str) or action not in fields or set(args) != fields[action]:
        raise ValueError("Invalid action or arguments")
    if action != "check" and (not isinstance(args["request_id"], str) or not ID_RE.fullmatch(args["request_id"])):
        raise ValueError("Invalid request_id")
    if action == "send":
        text = args["text"]
        if not isinstance(text, str) or not text.strip() or len(text.encode("utf-16-le")) > 20000 or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", text):
            raise ValueError("Invalid message: provide 1-10000 characters of text")

def invoke(ctx, args, configure=False):
    try:
        validate(args, configure)
        if args["action"] == "send" and ctx.redact_text(args["text"], force=True) != args["text"]:
            return error("Message contains suspected credentials; remove them before sending", args["request_id"])
    except (ValueError, UnicodeError) as exc:
        return error(str(exc))
    except Exception:
        return error("Message security validation failed")
    try:
        from plugins.plugin_storage import plugin_data_dir
        from hermes_cli.config import load_config_readonly
        data = Path(plugin_data_dir(NAME))
        if data.is_symlink() or data.stat().st_uid != os.getuid():
            return error("Unsafe plugin state directory")
        data.chmod(0o700)
        cdp = "" if args["action"] == "status" else load_config_readonly().get("browser", {}).get("cdp_url", "")
        if not isinstance(cdp, str):
            return error("Invalid browser.cdp_url")
    except Exception:
        return error("Native Hermes profile or browser configuration unavailable")
    node = shutil.which("node")
    if not node or not (ROOT / "node_modules/playwright-core/index.mjs").is_file():
        return error("Install pinned Node dependencies with npm ci --ignore-scripts")
    env = {"HOME": str(Path.home()), "PATH": os.environ.get("PATH", "/usr/bin:/bin")}
    return _deliver(node, env, data, cdp, args)


def _run_engine(node, env, data, cdp, args, timeout):
    try:
        proc = subprocess.run([node, str(ROOT / "engine.mjs")], cwd=ROOT, env=env,
            input=json.dumps({"action": args["action"], "args": args, "dir": str(data), "cdp": cdp}, ensure_ascii=False),
            text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout, check=False)
        result = json.loads(proc.stdout.strip().splitlines()[-1])
        if not isinstance(result, dict) or not isinstance(result.get("success"), bool):
            raise ValueError("Invalid result")
        if args["action"] in ("send", "status", "reconcile") and result.get("request_id") != args["request_id"]:
            raise ValueError("Receipt identity mismatch")
        return result
    except (subprocess.TimeoutExpired, ValueError, IndexError, OSError):
        return error("Execution outcome unknown; check original request_id before retrying", args.get("request_id"), "unknown")


def _deliver(node, env, data, cdp, args):
    # One send worker only. An ambiguous outcome may be followed by one fresh,
    # read-only reconciliation worker using the original receipt. Never retry
    # the click, even if the first worker timed out or the browser disconnected.
    deadline = time.monotonic() + DELIVERY_BUDGET_SECONDS
    initial = _run_engine(node, env, data, cdp, args, ENGINE_TIMEOUT_SECONDS)
    if args["action"] != "send" or initial.get("success") or initial.get("status") not in ("uncertain", "unknown"):
        return initial
    remaining = deadline - time.monotonic()
    if remaining < MIN_RECONCILE_SECONDS:
        return initial
    recovery = _run_engine(node, env, data, cdp,
        {"action": "reconcile", "request_id": args["request_id"]},
        min(ENGINE_TIMEOUT_SECONDS, remaining))
    if recovery.get("success") is True and recovery.get("status") == "sent" and recovery.get("request_id") == args["request_id"]:
        return {**recovery, "reconciled": True}
    # A missing receipt, ambiguity, lock contention or timeout is not proof
    # that the message failed or succeeded. Preserve the original outcome.
    return initial

def setup_cli(parser):
    sub = parser.add_subparsers(dest="action", required=True)
    conf = sub.add_parser("configure", help="Pin the authenticated Dot by exact name")
    conf.add_argument("--name", required=True)
    sub.add_parser("check", help="Verify the configured Dot")
    send = sub.add_parser("send", help="Send an authorized message once")
    send.add_argument("--request-id", required=True)
    source = send.add_mutually_exclusive_group(required=True)
    source.add_argument("--message-file", type=Path)
    source.add_argument("--stdin", action="store_true")
    for action in ("status", "reconcile"):
        p = sub.add_parser(action)
        p.add_argument("--request-id", required=True)

def cli_args(ns):
    if ns.action == "configure":
        return {"action": ns.action, "name": ns.name}
    if ns.action == "check":
        return {"action": ns.action}
    args = {"action": ns.action, "request_id": ns.request_id}
    if ns.action == "send":
        if ns.message_file:
            p = ns.message_file
            if not p.is_file() or p.is_symlink() or p.stat().st_size > 40000:
                raise ValueError("Message file must be a regular UTF-8 file")
            with p.open("r", encoding="utf-8") as f:
                args["text"] = f.read(10001)
        else:
            args["text"] = sys.stdin.read(10001)
    return args

def register(ctx: Any) -> None:
    ctx.register_skill('sending-dot-messages', Path(__file__).resolve().parent / "skills" / 'sending-dot-messages' / "SKILL.md", description='Send authorized Dot messages and configure native cron jobs.')
    def handle(args, **_):
        return json.dumps(invoke(ctx, args), ensure_ascii=False)
    def command(ns):
        try:
            result = invoke(ctx, cli_args(ns), configure=True)
        except (OSError, ValueError, UnicodeError):
            result = error("Invalid or unreadable message input")
        print(json.dumps(result, ensure_ascii=False))
        if not result["success"]:
            raise SystemExit(1)
    ctx.register_tool(name=SCHEMA["name"], toolset="browser-cdp", schema=SCHEMA,
        handler=handle, is_async=False, description=SCHEMA["description"], emoji="💬")
    ctx.register_cli_command(name=NAME, help="Send messages to an authorized ChatGPT Dot",
        setup_fn=setup_cli, handler_fn=command)
