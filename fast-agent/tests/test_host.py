"""Runs the hook, the turn lines and the command through fast-agent's own loaders.

    npm install
    uv run --no-project --with fast-agent-mcp --with pytest --with pytest-asyncio pytest fast-agent/tests
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fast_agent.command_actions import PluginCommandActionContext
from fast_agent.command_actions.loader import load_plugin_command_action_function
from fast_agent.core.agent_app import AgentApp
from fast_agent.plugins.manifest import load_plugin_manifest
from fast_agent.tools.hook_loader import load_tool_runner_hooks
from fast_agent.types import PromptMessageExtended
from fast_agent.ui.live.display_adapter import LiveDisplay
from fast_agent.ui.live.model import PluginPostTurnItem, SessionActivityStore
from fast_agent.ui.live.reducer import ActivityReducer
from fast_agent.ui.live.renderers import render_plugin_post_turn_lines
from mcp_types import CallToolRequest, CallToolRequestParams, CallToolResult, TextContent

PLUGIN = Path(__file__).resolve().parents[1]

# The portal's answer, as a client that gets citations receives it.
FETCH = """
import { connect } from './src/interceptors/host.ts';
const portal = await connect('../citations/portal-server.ts', {}, { PORTAL_CITE_UNDECLARED: '1' });
console.log(JSON.stringify(await portal.callTool({ name: 'statistics', arguments: { topic: process.argv[1] } })));
await portal.close();
"""


def portal_result(topic: str) -> CallToolResult:
    done = subprocess.run(
        ["node", "--import", "tsx", "--input-type=module", "-e", FETCH, topic],
        cwd=PLUGIN.parent, capture_output=True, encoding="utf-8", timeout=60,
    )
    assert done.returncode == 0, done.stderr
    return CallToolResult.model_validate(json.loads(done.stdout))


async def command(arguments: str) -> str:
    handler = load_plugin_command_action_function("./commands.py:citation_audit", base_path=PLUGIN)
    result = await handler(PluginCommandActionContext(command_name="citation-audit", arguments=arguments, agent=None, is_tui=True))  # type: ignore[arg-type]
    assert result is not None and not isinstance(result, str)
    return result.markdown or result.message or ""


async def play(topic: str) -> tuple[CallToolResult, str]:
    """What the model gets, and what the player sees."""
    call = CallToolRequest(method="tools/call", params=CallToolRequestParams(name="portal__statistics", arguments={"topic": topic}))
    asked = PromptMessageExtended(role="assistant", tool_calls={"a": call})
    came_back = PromptMessageExtended(role="user", tool_results={"a": portal_result(topic)})
    hooks = load_tool_runner_hooks({"after_tool_call": "./hook.py:audit_results"}, PLUGIN)
    assert hooks and hooks.after_tool_call
    await hooks.after_tool_call(SimpleNamespace(_agent=None, turn_messages=[asked], iteration=1), came_back)  # type: ignore[arg-type]

    store = SessionActivityStore()
    reducer = ActivityReducer(store)
    agent: Any = SimpleNamespace(
        name="agent", usage_accumulator=None, context=None, display=LiveDisplay(store=store, reducer=reducer),
        message_history=[
            PromptMessageExtended(role="user", content=[TextContent(type="text", text="hi")]), asked, came_back,
        ],
    )
    spec = load_plugin_manifest(PLUGIN).post_user_turn
    assert spec
    reducer.begin_turn("hi", agent_name="agent")
    await AgentApp({"agent": agent}, plugin_post_user_turn=(spec,))._show_plugin_post_user_turn("agent", {})
    items = [i for i in store.turns[-1].items if isinstance(i, PluginPostTurnItem)]
    shown = "\n".join(line.plain for i in items for line in render_plugin_post_turn_lines(i, cols=300, no_color=False))
    assert came_back.tool_results
    return came_back.tool_results["a"], shown


@pytest.mark.asyncio
async def test_each_mode_decides_what_the_model_gets() -> None:
    raw = portal_result("unemployment")
    text = raw.content[0].text  # type: ignore[union-attr]

    await command("audit")
    result, shown = await play("unemployment")
    assert result.content[0].text == text  # type: ignore[union-attr]
    assert "statistics(unemployment) · audit · 2 passed" in shown

    await command("strip")
    result, shown = await play("unemployment")
    stripped = result.content[0].text  # type: ignore[union-attr]
    assert stripped != text and "[c2]" in text and "[c2]" not in stripped
    assert "3 stripped, 1 flagged" in shown
    assert "quote" in await command("")

    await command("block")
    result, shown = await play("unemployment")
    assert result.is_error and "-32602" in result.content[0].text  # type: ignore[union-attr]
    assert text not in result.content[0].text and not result.meta  # type: ignore[union-attr]
    assert "blocked (-32602)" in shown


@pytest.mark.asyncio
async def test_an_uncited_answer_gets_a_warning_line() -> None:
    await command("strip")
    _, shown = await play("inflation")
    assert "no citations" in shown and "uncited" in shown
