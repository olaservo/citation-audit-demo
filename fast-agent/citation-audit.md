---
name: citation-audit
servers:
  - portal
tool_hooks:
  after_tool_call: ./hook.py:audit_results
---

You are a helpful assistant.

Answer questions about official statistics with the `statistics` tool. Keep the tool's citation markers beside the figures they support.

{{serverInstructions}}

{{env}}
