"""The audited citations, under the finished turn."""

from __future__ import annotations

import re
import sys
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.parse import urlsplit

from rich.markup import escape

sys.path.insert(0, str(Path(__file__).resolve().parent))
import audits  # noqa: E402

if TYPE_CHECKING:
    from fast_agent.plugins import PluginPostUserTurnContext

MARK = {"passed": "+", "stripped": "-", "flagged": "!"}


def _short(reasons: list[str]) -> str:
    """The first reason without the URL or quote it ends in."""
    first = re.sub(r': (https?:|file:|")[\s\S]*$', "", reasons[0] if reasons else "")
    first = re.sub(r" in https?:\S+$", " in the source", first).replace("`", "")
    return f"{len(reasons)} checks failed: {first}" if len(reasons) > 1 else first


def _row(c: dict[str, Any]) -> str:
    key, name = c["key"], c.get("name", "")
    label = " ".join(part for part in ("" if key == name else f"[{key}]", name) if part)
    if c["status"] != "passed":
        color = audits.COLOR[c["status"]]
        return f"  [{color}]{MARK[c['status']]} {c['status']:<11}[/]{escape(label)} [dim]· {escape(_short(c['reasons']))}[/]"
    quote = c.get("quote")
    word = quote if quote in ("verified", "unverified") else "passed"
    # An unverified quote passed every check that ran, so it is drawn plain.
    start = f"? {word:<11}" if word == "unverified" else f"[green]+ {word:<11}[/]"
    credit = "".join(f" · {part}" for part in (c.get("license"), c.get("credit")) if part)
    # Only a citation that passed every check is drawn with a link.
    url = c.get("url")
    link = f" [dim]·[/] [cyan][link={url}]{escape(urlsplit(url).hostname or url)}[/link][/]" if url else ""
    return f"  {start}{escape(label)}[dim]{escape(credit)}[/]{link}"


def _lines(report: dict[str, Any]) -> list[str]:
    lines = [f"[bold]Citations[/] [dim]statistics({escape(report['topic'])}) · {report['mode']} ·[/] {audits.summary(report)}"]
    if not report["citations"]:
        lines.append("  [yellow]! uncited[/]    [dim]the answer names no dataset, so its figures cannot be traced to a source[/]")
    # The ones a check failed first.
    lines += [_row(c) for c in sorted(report["citations"], key=lambda c: c["status"] == "passed")]
    return lines


def audited_citations(ctx: PluginPostUserTurnContext) -> str | None:
    lines: list[str] = []
    for message in ctx.turn_messages:
        for call_id in message.tool_results or {}:
            report = audits.state.waiting.pop(call_id, None)
            if report:
                lines += _lines(report)
    if not lines:
        return None
    return "\n".join([*lines, "  [dim]/citation-audit for the findings, or /citation-audit strip to change the mode[/]"])
