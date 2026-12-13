"""What the hook, the turn lines and the command share.

fast-agent loads each handler file as its own module. They import this one by name, so it
is loaded once.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

DEMO = Path(__file__).resolve().parents[1]
MODES = ("audit", "strip", "block")
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0


@dataclass
class State:
    mode: str = os.environ.get("CITATION_AUDIT_MODE", "audit")
    # Reports by tool call id, from the hook until the turn ends.
    waiting: dict[str, dict[str, Any]] = field(default_factory=dict)
    last: dict[str, Any] | None = None


state = State()
if state.mode not in MODES:
    raise ValueError(f"unknown CITATION_AUDIT_MODE {state.mode!r}: expected {', '.join(MODES)}")


def keep(call_id: str, report: dict[str, Any]) -> None:
    state.waiting[call_id] = state.last = report
    # A turn that fails never collects its reports.
    while len(state.waiting) > 50:
        state.waiting.pop(next(iter(state.waiting)))


def run_audit(result: dict[str, Any], mode: str) -> dict[str, Any]:
    done = subprocess.run(
        ["node", "--import", "tsx", "src/interceptors/result-cli.ts", mode],
        cwd=DEMO,
        input=json.dumps(result),
        capture_output=True,
        encoding="utf-8",
        timeout=60,
        creationflags=NO_WINDOW,
    )
    if done.returncode != 0:
        raise RuntimeError((done.stderr.strip().splitlines() or [f"result-cli exited {done.returncode}"])[-1])
    return json.loads(done.stdout)


COLOR = {"passed": "green", "stripped": "red", "flagged": "yellow"}


def summary(report: dict[str, Any]) -> str:
    """The counts as Rich markup, each in its status colour."""
    return "[dim], [/]".join(f"[{COLOR[status]}]{text}[/]" for status, text in counts(report))


def counts(report: dict[str, Any]) -> list[tuple[str, str]]:
    """(status, text) per status present, such as ("passed", "2 passed (1 unverified)")."""
    if report["outcome"] == "blocked":
        return [("stripped", f"blocked ({report['error']['code']})")]
    rows = report["citations"]
    if not rows:
        return [("flagged", "no citations")]
    unverified = sum(1 for r in rows if r["status"] == "passed" and r.get("quote") == "unverified")
    parts = []
    for status in ("passed", "stripped", "flagged"):
        count = sum(1 for r in rows if r["status"] == status)
        if count or status == "passed":
            note = f" ({unverified} unverified)" if status == "passed" and unverified else ""
            parts.append((status, f"{count} {status}{note}"))
    return parts
