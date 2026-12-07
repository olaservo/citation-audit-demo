# citation-audit mod for Claude Code

Makes Claude Code the host in the [citation audit demo](../../README.md). Written against Claude Code 2.1.322 and rechecked on 2.1.323 and 2.1.325. The screenshots are from 2.1.325.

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

To start Claude Code somewhere else, set the mod's `demoDir` option to the clone and add the portal server to that session's MCP config.

## Use

Ask for statistics on `unemployment`, `population`, or `inflation`.

- The model receives the audited text and a note listing which citations passed, were stripped, or were flagged. Each tool call's references and link definitions carry a prefix, unique in the session, so labels from two tool calls never collide, while the visible text stays the server's: `[c1]` arrives as `[c1][k3f9-c1]`, which renders as "c1". The `citation-namespace` interceptor writes them, and the mod passes them on as given: the note names each citation in that form and tells the model to keep the bracketed labels and link definitions exactly as given when it uses a figure, so the host can tie each claim to its source.
- A band above the prompt shows the last audit, one line per citation. Only a passed citation is drawn as a link, with its license, who to credit, and an `open` button.
- The same lines appear under the tool call's row.
- An answer with no citations gets a warning line.
- A call the server answers with an error, such as invalid arguments, is not audited: the model gets the error with no note, and the band, the pane, and the count of audited calls leave it out.
- `/citation-audit` opens a pane with the findings. `/citation-audit audit`, `strip`, or `block` sets the mode, matching scenarios 2 to 4 in the main README.
- In `block` mode the model receives the `-32602` error in place of the result.

The `unemployment` answer in `strip` mode:

![The statistics call with its audited citations under it, the model's answer, and the band above the prompt. Two citations passed, three were stripped, and one is flagged.](../../docs/screenshots/strip.png)

The pane:

![The citation audit pane, with the mode buttons, one line per citation, and the findings.](../../docs/screenshots/pane.png)

The same answer in `block` mode:

![The statistics call refused with error -32602 and the reasons, and the band showing the result as blocked.](../../docs/screenshots/block.png)

`npm run test:mod` runs the mod's tests.

## How it works

A mod cannot read a result's `_meta` and cannot call an interceptor. So for each `statistics` call the mod runs `src/audit-cli.ts`, which calls the tool itself, runs the interceptors, and prints a report. The portal server in `.mcp.json` only lists the tool for the model. Each call starts three Node processes.

Since each run is a new host, the mod keeps the session's prefix allocator in its state: a key and a counter. On the first call it makes the key, 32 bytes from the hook environment's `crypto.getRandomValues`. Before each run it reserves the next counter value with `update`, which writes with compare-and-set and tries again on a miss, so two calls that run at the same time get different values under the same key. It passes `prefixKey` and `prefixIndex` to `src/audit-cli.ts`, which turns them into the call's prefix. The key is not in the report, the note for the model, or what the mod draws.

`types/index.d.ts` copies the report types from `src/host.ts`. Keep the two in step.

## What Claude Code passes on

Tested on 2.1.322, 2.1.323, and 2.1.325 with a server that puts a marker in each part of a result. `npm run probe` reruns the test with the server in [`probe/`](../../probe). On 2.1.325 the outcome was the same over protocol 2025-06-18 and 2026-07-28.

| Part of the result | Model | Mod | Session record |
| --- | --- | --- | --- |
| `content` text | yes | yes | yes |
| A content block's own `_meta` | no | yes | yes |
| Result `_meta` | no | no | yes |
| Top-level `citations` | no | no | no |

"Mod" is the `tool.call` hook and `$.mcp.call`. "Session record" is `tool_use_result` in `stream-json` output. If the result has `structuredContent`, the model and the mod get that as text and the content blocks are dropped.
