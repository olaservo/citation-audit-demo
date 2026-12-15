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
        ["node", "--import", "tsx", "src/interceptors/audit-cli.ts", mode],
        cwd=DEMO,
        input=json.dumps({"result": result}),
        capture_output=True,
        encoding="utf-8",
        timeout=60,
        creationflags=NO_WINDOW,
    )
    if done.returncode != 0:
        raise RuntimeError((done.stderr.strip().splitlines() or [f"audit-cli exited {done.returncode}"])[-1])
    return json.loads(done.stdout)


COLOR = {"passed": "green", "stripped": "red", "flagged": "yellow"}
TONE = {"ok": "green", "error": "red", "warning": "yellow"}


def summary(report: dict[str, Any]) -> str:
    """The report's counts as Rich markup, each in its colour."""
    return "[dim], [/]".join(f"[{TONE[part['tone']]}]{part['text']}[/]" for part in report["summary"])
