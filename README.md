# Citation audit demo

An open data portal's MCP tool answers questions about official statistics and cites its datasets with SEP-3094 citations, carried in the result's `_meta`. Before the answer reaches the user, the host hands it to an Interceptor Server (SEP-2624) that reports bad citations and can remove them.

- Interceptors: the working group draft of [SEP-2624](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2624), `docs/sep.md` at 07c89a2 in [experimental-ext-interceptors](https://github.com/modelcontextprotocol/experimental-ext-interceptors).
- Citations: [SEP-3094](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3094) at 109bbfe. A maintainer asked on 2026-11-06 that the proposal go through a working group as an extension, and the PR was closed on 2026-11-08.
- SDK: `@modelcontextprotocol/client` and `@modelcontextprotocol/server` 2.4.0, protocol 2026-07-28, stdio.

## Why open data

The scenario follows a use case the [Open Knowledge Foundation](https://okfn.org) (OKFN) raised [on SEP-3094](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3094#issuecomment-5522484672). Open licenses can make attribution a [legal requirement of reuse](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3094#discussion_r4376650397), and public data producers depend on that visibility for funding. OKFN asked for clients that demand citations or warn the user, for servers that can decline clients that will not show them, and for clients that are "more compliant by design". The demo implements one version of each.

This is independent work and not officially associated with OKFN.

## Citations in `_meta`

SEP-3094 puts citations in a new top-level field on the tool result. The demo puts them in the result's `_meta`, an option the SEP's author [raised](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3094#issuecomment-6401849044).

- The text in `content` has the `[c1]` markers and their links. The model reads this.
- `_meta["io.github.olaservo/citations"]` has the citation details: name, publisher, license, and quoted row. The host keeps this to draw the citations.
- The interceptors get the whole result and check one against the other.
- A citation can also point at a value in the result with `pointer`, a JSON Pointer such as `/structuredContent/population/2026`. Structured data has no text to put a marker in.

The MCP specification does not say whether a host should show `_meta` to the model. The demo's host does not.

[docs/sep-divergences.md](docs/sep-divergences.md) gives each difference from the SEPs and its reason. The checks reach the text and the citations only through the helpers in `src/citations/types.ts`.

## The data

The citations point at real Central Statistics Office datasets on [data.gov.ie](https://data.gov.ie), published under CC BY 4.0 and retrieved on 2026-11-11. The demo makes no network requests.

- `corpus/datasets.json` holds the CKAN catalogue records. Each citation's name, license, and publisher come from its record.
- `corpus/PEA01.txt` and `MUM01.txt` are extracts of the CSV files. A citation quotes one CSV row, and the quote check looks for it there. QLF51 has no extract, so its quote is reported as unverified.
- The `unemployment` answer is partly wrong on purpose. Every flawed citation is invented and points at a fictional Northmark dataset on `data.example.org`, a staging address, or nothing. No real dataset is cited for a wrong figure.
- The `inflation` figure is real (CSO table CPM18) and comes with no citation.

The Central Statistics Office and data.gov.ie have no part in this demo.

## Run

Requires Node 24 or later.

```
git clone https://github.com/olaservo/citation-audit-demo
cd citation-audit-demo
npm install
npm run demo
npm test
```

## How it works

The code is in two parts. `src/citations/` is the citation payload: the portal server, the citation types and `_meta` helpers, how a client declares support, and the markdown link parser. It does not use interceptors. `src/interceptors/` audits that payload with SEP-2624 interceptors and imports from `src/citations/`.

`src/interceptors/host.ts` is the invoker. It calls the `statistics` tool on `src/citations/portal-server.ts`, then runs the interceptors served by `src/interceptors/interceptor-server.ts`. The checks themselves are plain functions in `src/interceptors/citation-checks.ts`.

```mermaid
sequenceDiagram
    participant H as Host
    participant P as Portal server
    participant I as Interceptor Server
    H->>P: tools/call statistics
    P-->>H: text, and citations in _meta
    Note over H,I: The four validators run at the same time
    H->>I: interceptor/invoke, once per validator
    I-->>H: valid, messages
    Note over H,I: If an active validator reports an error, the host returns -32602 and stops here
    H->>I: interceptor/invoke citation-filter
    I-->>H: modified, payload
    Note over H: The host delivers the result
```

All five interceptors hook the `tools/call` response and declare `mode: "audit"`. The host can override that per interceptor.

| Name | Type | Reports or does |
| --- | --- | --- |
| `citation-binding` | validation | Malformed entries, entries with none of `id`, `name`, `url`, markers in `content` that don't line up with entries in `_meta`, and a `pointer` that names nothing in the result. Optionally, a result with no citations. |
| `citation-url-policy` | validation | Any URL a reader could follow with a scheme other than `https`, or a private, loopback, or link-local host. |
| `citation-quote-check` | validation | A quoted `text` that is not in the cited dataset. `failOpen: true`. |
| `citation-license` | validation | A citation with no `license`, or an attribution license with no `publisher` or `author` to credit. |
| `citation-filter` | mutation | Removes citations with an error from the first three checks, with their markers. The claim stays in the text, uncited. |

The filter never removes a citation for a license error, because that would also remove the credit the license requires.

## What the demo shows

1. `population`: sound citations in the SEP's three link forms, one block-level citation, and one bound by `pointer` to a figure in `structuredContent`. Everything passes.
2. `unemployment` in audit mode: two sound citations and four flawed ones (a figure the dataset does not contain, an entry with no `id`, `name`, or `url`, a private staging URL, and a share-alike dataset with nobody to credit). The text also has a `[c3]` marker with no citation, which is a warning. Findings are logged and the result is delivered unchanged.
3. The same call with the filter promoted to `active`. Three citations are stripped. The share-alike one is delivered flagged.
4. The same call with three validators also promoted to `active`. The result is blocked with `-32602`.
5. `inflation`: no citations, delivered with a warning.
6. A client that declares no citation support gets the text and no citations in `_meta`. With `PORTAL_REQUIRE_RENDER=1` the portal refuses it with a tool error.
7. That client calls through `src/interceptors/gateway.ts`, which runs the audit for it. `strip` mode returns the stripped text and `block` mode returns `-32602`.

Each citation ends the audit `passed`, `flagged` (an error, not removed), or `stripped`. Only an `error` finding flags, strips, or blocks. A passed citation that quotes its source is shown as `verified` or, when the auditor has no copy of the source, `unverified`.

## Through a gateway

`src/interceptors/gateway.ts` is an MCP server that runs the host for every `tools/call`, so any MCP client gets audited text with no mod. `GATEWAY_MODE` is `audit`, `strip` (default), or `block`. Findings go to stderr.

```
claude --mcp-config gateway.mcp.json --strict-mcp-config
```

The gateway passes the citations on only to a client that declares support, so it cannot make a client draw them.

## In Claude Code

`mods/citation-audit` makes Claude Code the host and draws the audited citations in the terminal. See [its README](mods/citation-audit/README.md).

![Claude Code in strip mode: the statistics call with its audited citations under it, the model's answer, and the band above the prompt. Two citations passed, three were stripped, and one is flagged.](docs/screenshots/strip.png)

<details>
<summary>Watch the demo (1:12)</summary>

https://github.com/user-attachments/assets/bfea4de2-f535-42b3-903a-4851d2b15e22

</details>

## In goose

Ukjae Jeong's prototype of SEP-2624 in goose ([branch](https://github.com/jeongukjae/aaif-goose/tree/interceptors), discussed in [aaif-goose/goose#14119](https://github.com/aaif-goose/goose/issues/14119)) makes goose the host. Goose discovers the Interceptor Server as an extension, hides its tools, and runs the chain on every tool result. It sends no overrides or config, so each interceptor runs in its declared mode. `CITATION_AUDIT_MODE` declares the modes that `audit`, `strip`, or `block` set as overrides in the other hosts. Goose does not declare the citations extension, so `PORTAL_CITE_UNDECLARED=1` makes the portal send citations anyway.

<details>
<summary>Watch the demo (1:18)</summary>

https://github.com/user-attachments/assets/e37e3e4b-acc7-4b03-9979-415c66c97543

</details>

Build goose from the branch. The branch pins rmcp 3.5.1, and with it goose's discovery fails with "Unexpected response type". The TypeScript SDK adds `_meta` to every result, and rmcp 3.5.1 reads an `interceptors/list` result with `_meta` as an empty `CallToolResult`. rmcp 3.9.0 fixes this, so update the lockfile before building:

```
git clone --branch interceptors https://github.com/jeongukjae/aaif-goose.git
cd aaif-goose
cargo update -p rmcp --precise 3.9.0
cargo update -p rmcp-macros --precise 3.9.0
cargo build -p goose-cli
```

From this folder, with goose's provider configured:

```
goose run --no-session \
  --with-extension "portal:PORTAL_CITE_UNDECLARED=1 node --import tsx src/citations/portal-server.ts" \
  --with-extension "citations:CITATION_AUDIT_MODE=strip node --import tsx src/interceptors/interceptor-server.ts" \
  --text "Call the portal statistics tool with topic unemployment, then quote the tool's text."
```

In `strip` mode the model gets the filtered text, with the `c2` and `c4` markers and link definitions removed. In `block` mode goose replaces the result with an error that starts "Tool response blocked by interceptor:" and gives the first error of each validator that blocked. Goose's providers send the model only the result's `content`, so the citations in `_meta` stay with the host, and goose draws nothing from them.

## In fast-agent

`fast-agent/` makes [fast-agent](https://github.com/evalstate/fast-agent) the host, in its live TUI (`--live`) or the classic one. Tested in the live TUI on Windows 11 with 0.10.82. The tests in `fast-agent/tests` also pass on fast-agent's main at 0dd10d9c. `npm run test:fast-agent` runs them with uv.

- An agent card hook (`after_tool_call`) runs the interceptors on each `statistics` result before the model sees it. fast-agent keeps a result's `_meta`, so the hook audits the result the model would have got, with no second call to the tool. In `strip` mode the model gets the filtered text. In `block` mode, or when the audit cannot run, it gets an error.
- A plugin draws the audited citations under the turn. `/citation-audit` lists the findings, and `/citation-audit audit`, `strip`, or `block` sets the mode for the next call. `CITATION_AUDIT_MODE` sets the mode at start.

<details>
<summary>Watch the demo (1:09)</summary>

https://github.com/user-attachments/assets/14ceebca-b564-4788-ae46-d4b58969a57d

</details>

The plugin runs the demo's own code, so link it from the clone, after `npm install`. A copy does not work.

```
ln -s "$PWD/fast-agent" ~/.fast-agent/plugins/citation-audit
cmd /c mklink /J "%USERPROFILE%\.fast-agent\plugins\citation-audit" "%CD%\fast-agent"
```

The first line is for macOS and Linux, the second for Windows. Then in `~/.fast-agent/fast-agent.yaml`:

```yaml
plugins:
  enabled:
    - citation-audit
mcp:
  servers:
    portal:
      command: node
      args: ["--import", "tsx", "src/citations/portal-server.ts"]
      cwd: /path/to/citation-audit-demo
      env:
        PORTAL_CITE_UNDECLARED: "1"
```

fast-agent has no setting to declare a client extension, so `PORTAL_CITE_UNDECLARED=1` makes the portal send citations anyway.

```
fast-agent go --live --card ~/.fast-agent/plugins/citation-audit/citation-audit.md
```

## Where the demo differs from the SEPs

The main differences and their reasons are in [docs/sep-divergences.md](docs/sep-divergences.md). The smaller ones:

- `citation-url-policy` and `citation-license` are deployment policies. SEP-3094 restricts only what a client fetches automatically, and does not mention licenses. `license` is a schema.org property outside the SEP's subset, read here as a string.
- `citation-url-policy` does not resolve DNS names.
- An interceptor invoked with `timeoutMs` runs on a worker thread, and the server terminates the worker when the time runs out. The server keeps spare workers loaded, so only its first timed call waits for one to load. The invoker sets no timer of its own, since SEP-2624 gives `timeoutMs` to the Interceptor Server.
- The gateway and `audit-cli` log each invocation to stderr: the payload, the resolved `mode` and `failOpen` and whether each came from an override or the default, and the outcome. The payload is not redacted, since the demo's data holds no personal details.
- SEP-2624 shows `lastValidPayload` in its mutation error and does not define it. The demo puts the original payload there, because mutations must be atomic.
- The result schemas require `interceptor`, `type`, and `phase`, as the SEP-2624 interfaces do. The SEP's example responses omit them.
- The server accepts an `interceptor/invoke` whose `context` has no `timestamp`, as goose's prototype sends. SEP-2624 types it as required.
- The demo does not read an interceptor's `compat`, or a validation result's `suggestions` or `signature`.
- The filter's own run of the three checks uses their default severities.
- `mcp:annotations.lastModified` carries CKAN's date for the data's last update, with no time. The SEP's JSON-LD context types it `xsd:dateTime`.
- `@context` is ignored. Every citation is read in the default MCP format.
- Mutator ordering, `failOpen`, and hook narrowing in `src/interceptors/invoker.ts`, and the timeout in `src/interceptors/interceptor-server.ts`, are implemented but never triggered by the demo.
- `src/citations/markdown-links.ts` parses the text as CommonMark, with no GFM extensions: a bare URL or raw HTML link is not checked. It also counts a `[c1]` marker that has no definition, which CommonMark treats as literal text, so the binding check can warn about it.

## Open questions

### Showing citations

- The model sees the markers and links but not the citation details. Is that enough for it to cite well, or should the host pass some details on?
- If the model's answer leaves out a marker, does a client that said it shows citations still have to show that one?
- Should a server send citations to a client that did not say it supports them? SEP-3094 says it should omit them. Nothing in the MCP specification stops a server putting them in `_meta`.

### Licenses and credit

- A server that leaves out citations for a client without support still sends the text. Licensed data then reaches a client that shows no credit. Should the server send less, or refuse?
- Is a tool error the right way for a server to refuse a client that will not show citations? SEP-3094 does not define one.
- Removing a bad citation also removes the credit its license requires. Who decides whether to keep it or block the result: the auditor or the server?
- How should a server mark a citation that must not be removed, or pass on share-alike terms?

### Interceptors and gateways

- A result's `_meta` also holds protocol data, such as the server's name and version. Should an interceptor see it, and may a mutator change it?
- If a mutator reorders or removes parts of a result, pointers into it break. Should the mutator have to fix them?
- Should a gateway tell the server what it supports itself, or what its client supports?

### Structured data and code mode

- A pointer names one value. Should a citation be able to cover several values, or a range?
- In code mode, generated code decides what the model sees. How does the host know which citations the output depends on?
- Should some citation fields go in the result data itself, where the model and generated code can read them?

### The next iteration

- Should the next iteration of SEP-3094 say exactly where citations go, or only that the model gets the text and the host gets the details?

## Acknowledgements

This demo builds on work by members of the MCP community.

- SEP-2624, interceptors: authored by [Sambhav Kothari](https://github.com/sambhav), [Kurt Degiorgio](https://github.com/Degiorgio), and [Peder Holdgaard Pedersen](https://github.com/PederHP), with implementation work in the Interceptors Working Group by [Ukjae Jeong](https://github.com/jeongukjae) and [Monika Campbell](https://github.com/monikaicampbell).
- SEP-3094, citations: authored by [Karthik Palaniappan](https://github.com/karth295).
- The open data use case and the attribution requirements: [Patricio Del Boca](https://github.com/pdelboca) of the Open Knowledge Foundation.
- The discussion on SEP-3094 also drew on [Samuel Klein](https://github.com/metasj), on the uses of citation for attribution, verification, and provenance, and [Mario](https://github.com/MarioPadilla), on citing private documents.
- [Kryspin Ziemski](https://github.com/kziemski) suggested the citations angle on the MCP contributors Discord and brought Karthik Palaniappan in.

They did not write or review this demo.
