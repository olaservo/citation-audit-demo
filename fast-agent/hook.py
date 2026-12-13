"""The agent card's after_tool_call hook. It makes fast-agent the host in SEP-2624 terms.

It runs after the tool returns and before the model sees the result, so a stripped citation
or a blocked result never reaches the model.
"""

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from typing import TYPE_CHECKING, Any

from mcp_types import CallToolResult, TextContent

sys.path.insert(0, str(Path(__file__).resolve().parent))
import audits  # noqa: E402

if TYPE_CHECKING:
    from fast_agent.hooks import HookContext

TOOL = "statistics"


def _refused(text: str) -> CallToolResult:
    return CallToolResult(content=[TextContent(type="text", text=text)], is_error=True)


async def audit_results(ctx: HookContext) -> None:
    calls: dict[str, Any] = {}
    for message in ctx.runner.turn_messages:  # type: ignore[attr-defined]
        calls.update(message.tool_calls or {})

    results = ctx.message.tool_results or {}
    for call_id, result in list(results.items()):
        call = calls.get(call_id)
        if call is None or result.is_error or call.params.name.split("__")[-1] != TOOL:
            continue
        mode = audits.state.mode
        payload = result.model_dump(mode="json", by_alias=True, exclude_none=True)
        try:
            report = await asyncio.to_thread(audits.run_audit, payload, mode)
        except Exception as exc:
            # An unaudited result is not delivered.
            results[call_id] = _refused(f"citation-audit: the audit could not run: {exc}")
            continue
        report["topic"] = str((call.params.arguments or {}).get("topic", ""))
        if report["outcome"] == "blocked":
            error = report["error"]
            head = f"{error['message']} ({error['code']}). The result was not delivered."
            results[call_id] = _refused("\n".join([head, *error["reasons"]]))
        else:
            results[call_id] = CallToolResult.model_validate(report.pop("delivered"))
        audits.keep(call_id, report)
