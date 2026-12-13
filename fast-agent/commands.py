"""/citation-audit: the last audit's findings, and the mode."""

from __future__ import annotations

import sys
from pathlib import Path
from typing import TYPE_CHECKING

from fast_agent.command_actions import PluginCommandActionResult
from rich.markup import escape
from rich.text import Text

sys.path.insert(0, str(Path(__file__).resolve().parent))
import audits  # noqa: E402

if TYPE_CHECKING:
    from fast_agent.command_actions import PluginCommandActionContext
    from fast_agent.command_actions.models import PluginCommandCompletion, PluginCommandCompletionContext


SEVERITY = {"error": "red", "warn": "yellow"}


def _show(ctx: PluginCommandActionContext, markup: str) -> PluginCommandActionResult:
    """Both terminal UIs draw a message as Rich markup. An ACP client gets it as plain text."""
    return PluginCommandActionResult(message=Text.from_markup(markup).plain if ctx.is_acp else markup)


async def citation_audit(ctx: PluginCommandActionContext) -> PluginCommandActionResult:
    wanted = ctx.arguments.strip()
    if wanted:
        if wanted not in audits.MODES:
            return _show(ctx, "Use audit, strip, or block.")
        audits.state.mode = wanted
        return _show(ctx, f"Citation audit mode: [bold]{wanted}[/]. [dim]It applies to the next call.[/]")

    report = audits.state.last
    head = f"[bold]Citation audit[/] [dim]· mode {audits.state.mode}[/]"
    if report is None:
        return _show(ctx, f"{head}\n[dim]No audits yet. Ask for statistics on population, unemployment, or inflation.[/]")
    lines = [head, f"statistics({escape(report['topic'])}) [dim]· {report['mode']} ·[/] {audits.summary(report)}"]
    for finding in report["findings"]:
        severity = finding["severity"]
        style = SEVERITY.get(severity, "dim")
        check = finding["interceptor"].removeprefix("citation-")
        lines.append(f"  [{style}]{severity:<6}[/]{check} [dim]· {escape(finding['message'])}[/]")
    if not report["findings"]:
        lines.append("  [dim]No findings.[/]")
    return _show(ctx, "\n".join(lines))


async def complete_mode(ctx: PluginCommandCompletionContext) -> list[PluginCommandCompletion | str]:
    return [mode for mode in audits.MODES if mode.startswith(ctx.current_token)]
