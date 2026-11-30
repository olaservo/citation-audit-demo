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

- The model receives the audited text and a note listing which citations passed, were stripped, or were flagged. Each tool call's labels carry a prefix, such as `[k3f9-c1]`, unique in the session, so labels from two tool calls never collide. The `citation-namespace` interceptor writes them, and the mod passes them on as given: the note shows those labels and tells the model to keep the bracketed labels and link definitions exactly as given when it uses a figure, so the host can tie each claim to its source.
- The model can call `citation_details` (`mcp__citation-audit__citation_details`) with a list of labels, exactly as they appear in the result, such as `["k3f9-c1", "k3f9-c2"]`, for each citation's status and reasons, name, publisher, license, the date its data last changed, the row it quotes and whether that was verified, its description, its thumbnail, and an attribution line to reuse. It gives a URL or a thumbnail only for a citation that passed. The note after each result mentions the tool.
- A band above the prompt shows the last audit, one line per citation. Only a passed citation is drawn as a link, with its license, who to credit, and an `open` button.
- The same lines appear under the tool call's row.
- An answer with no citations gets a warning line.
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

### The lookup tool

The mod registers `citation_details` with `$.tool.register` and answers it in a `tool.call` hook from the audits it stored, in `hooks/lookup.ts`. It never asks the server again, so the answer is what was audited. Since the hook answers ahead of the permission check and reads only the mod's state, the call needs no approval.

- Each row's `key` is its label as delivered, such as `k3f9-c1`, and is unique in the session, so the lookup finds a citation by its key alone, matched as CommonMark matches labels. A citation with no `id` has no label in the text; its key, such as `k3f9-#5`, is in the note. The mod does not read the prefix.
- The mod keeps the last 50 audits. A label in none of them is answered as unknown, or no longer in the session's audit history.
- A stripped or flagged citation, or any citation in a blocked result, gets no URL and no attribution line, and URLs in its reasons are withheld. A stripped citation's link can't be rebuilt from the answer.
- Name, description, quote, publisher, license, and dates come from the server. They are cut at a few hundred characters, have control and bidirectional characters removed, and are shown in double quotes under a line saying they are data, not instructions.

The report carries the quoted `text`, `description`, `pointer`, `datePublished`, `mcp:annotations.lastModified`, and the license URL for this. `isDeferred: false` keeps the tool's description in the prompt, which needs Claude Code v2.1.293 or later.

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
