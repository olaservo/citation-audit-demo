# citation-audit mod for Claude Code

Makes Claude Code the host in the [citation audit demo](../../README.md). Needs Claude Code 2.1.353 or later. Tested on 2.1.356. The screenshots are from 2.1.325.

## Install

The mod runs the demo's own code, so it needs a clone with `npm install` done. Start Claude Code in the clone so `.mcp.json` adds the portal server. To load the mod for one session:

```
claude --plugin-dir mods/citation-audit
```

Or install it from this repo's marketplace, inside Claude Code:

```
/plugin marketplace add olaservo/citation-audit-demo
/plugin install citation-audit@citation-audit-demo
```

To start Claude Code somewhere else, set the mod's `demoDir` option to the clone and add the portal server to that session's MCP config, with `PORTAL_CITE_UNDECLARED=1` in its `env` as in `.mcp.json`.

## Use

Ask for statistics on `unemployment`, `population`, or `inflation`.

- The model receives the audited text and a note listing which citations passed, were stripped, or were flagged.
- A band above the prompt shows the last audit, one line per citation. Only a passed citation is drawn as a link, with its license, who to credit, and an `open` button.
- The same lines appear under the tool call's row.
- An answer with no citations gets a warning line.
- The newest audits, about 18 `unemployment` calls' worth, are kept with the conversation and come back with `claude --resume`. An older call shows no citation list.
- `/citation-audit` opens a pane with the findings, which Escape closes. `/citation-audit audit`, `strip`, or `block` sets the mode, matching scenarios 2 to 4 in the main README.
- In `block` mode the model receives the `-32602` error in place of the result.

The `unemployment` answer in `strip` mode:

![The statistics call with its audited citations under it, the model's answer, and the band above the prompt. Two citations passed, three were stripped, and one is flagged.](../../docs/screenshots/strip.png)

The pane:

![The citation audit pane, with the mode buttons, one line per citation, and the findings.](../../docs/screenshots/pane.png)

The same answer in `block` mode:

![The statistics call refused with error -32602 and the reasons, and the band showing the result as blocked.](../../docs/screenshots/block.png)

`npm run test:mod` runs the mod's tests.

## How it works

The mod answers each `statistics` call itself. It calls the tool with `$.mcp.call`, which returns the result's `_meta`, and hands that result to `src/interceptors/audit-cli.ts`, which runs the interceptors and prints a report. A mod cannot call an interceptor, so each call starts two Node processes, the script and the Interceptor Server.

Claude Code does not declare the citations extension, so `PORTAL_CITE_UNDECLARED=1` in `.mcp.json` makes the portal send citations anyway.

Before 2.1.353, and while another mod may edit MCP results, Claude Code leaves `_meta` out. The mod then refuses the result, since it cannot tell a cited answer from an uncited one.

`types/index.d.ts` copies the report types from `src/interceptors/host.ts`. Keep the two in step.

## What Claude Code passes on

Tested on 2.1.356 with a server that puts a marker in each part of a result. `npm run probe` reruns the test with the server in [`probe/`](../../probe). Before 2.1.353, `$.mcp.call` left out the result's `_meta` too.

| Part of the result | Model | `tool.call` hook | `$.mcp.call` | Session record |
| --- | --- | --- | --- | --- |
| `content` text | yes | yes | yes | yes |
| A content block's own `_meta` | no | yes | yes | yes |
| Result `_meta` | no | no | yes | yes |
| Top-level `citations` | no | no | no | no |

"`tool.call` hook" is what `next(e)` returns to a mod. "Session record" is `tool_use_result` in `stream-json` output. If the result has `structuredContent`, the model and the hook get that as text and the content blocks are dropped. `$.mcp.call` returns those blocks as `serverContent`.
