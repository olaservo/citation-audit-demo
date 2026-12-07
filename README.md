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

[docs/sep-divergences.md](docs/sep-divergences.md) gives each difference from the SEPs and its reason. The checks reach the text and the citations only through the helpers in `src/types.ts`.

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

`src/host.ts` is the invoker. It calls the `statistics` tool on `src/portal-server.ts`, then runs the interceptors served by `src/interceptor-server.ts`. The checks themselves are plain functions in `src/citation-checks.ts`.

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
    H->>I: interceptor/invoke citation-namespace, with this tool call's prefix
    I-->>H: modified, payload
    Note over H: The host delivers the result
```

All six interceptors hook the `tools/call` response. Five interceptors run with `mode: "audit"` for demo purposes, and `citation-namespace` runs with `mode: "active"` to rewrite the citation labels into namespaces. The host can override that per interceptor.

| Name | Type | Reports or does |
| --- | --- | --- |
| `citation-binding` | validation | Malformed entries, entries with none of `id`, `name`, `url`, markers in `content` that don't line up with entries in `_meta`, and a `pointer` that names nothing in the result. Optionally, a result with no citations. |
| `citation-url-policy` | validation | Any URL a reader could follow with a scheme other than `https`, or a private, loopback, or link-local host. |
| `citation-quote-check` | validation | A quoted `text` that is not in the cited dataset. `failOpen: true`. |
| `citation-license` | validation | A citation with no `license`, or an attribution license with no `publisher` or `author` to credit. |
| `citation-filter` | mutation | Removes citations with an error from the first three checks, with their markers. The claim stays in the text, uncited. |
| `citation-namespace` | mutation | Rewrites the link labels in the text and every citation `id` under a prefix the host gives the tool call, keeping the visible text: `[c1]` becomes `[c1][k3f9-c1]`. `mode: "active"`, and runs after the filter. |

The filter never removes a citation for a license error, because that would also remove the credit the license requires.

A result with `isError: true`, such as the portal's answer to invalid arguments, is not an answer whose claims need sources, so no interceptor runs on it. The host passes it on without any citations it carries, so none reach a client unchecked. The gateway logs it as a tool error, and the mod passes it to the model with no note and does not count or keep it.

### Call-scoped labels

A citation `id` such as `c1` is a label local to one tool result. The `population` and `unemployment` results both cite `[c1]`, for PEA01 and MUM01, so once the model has both, `[c1]` is ambiguous. SEP-3094 has no uniqueness rule for `id`. So the host gives each tool call a prefix of four characters from `[a-z0-9]`, unique in the session, and `citation-namespace` rewrites the result under it.

- Only the reference part of a link is rewritten, so the reader still sees the server's label. A shortcut `[c1]` or collapsed `[c1][]` reference becomes the full reference `[c1][k3f9-c1]`, which renders as "c1"; a full reference `[text][c2]` becomes `[text][k3f9-c2]`; an image reference `![alt][c1]` becomes `![alt][k3f9-c1]`; and a definition `[c1]: url` becomes `[k3f9-c1]: url`. A shortcut reference is never followed by a link label, or CommonMark would have parsed it as a full one, so the label appended to it cannot join with the text after it.
- Every label with a definition or a citation is rewritten, so a server cannot point into another tool call's labels. A marker with neither renders as literal text either way, so it is left as sent: the demo's `[c3]` is delivered as `[c3]`. A marker with a citation and no definition is rewritten, so it still binds to its citation, though CommonMark renders `[c5][k3f9-c5]` as literal text. One shaped like a prefixed label is rewritten anyway: a server that sends `[abcd-c1]` gets `[abcd-c1][k3f9-abcd-c1]`. Labels are written in CommonMark's normalized form, so `[C1]` becomes `[C1][k3f9-c1]` and `[c1]` becomes `[c1][k3f9-c1]`, and duplicate ids within a single tool call share the same rewritten label. Code spans, code blocks, and raw HTML are left alone.
- Citations bound by `name` or `pointer`, and block-level ones with no `id`, have no label, so their text is not changed. The report carries the tool call's `prefix`, and each row has the call-scoped `key` and the server's `originalKey`.
- The checks and the filter run first and see the server's own ids, so findings name the original labels. A marker with no citation has no row to carry the call-scoped key, so the report names it by the label as delivered, and lists it in `uncitedMarkers`: `[c3]` for one with no definition, which is left as sent, and `[k3f9-c3]` for one with a definition.
- The prefix travels in the interceptor's per-call `config`, so the key stays with the host, and the Interceptor Server stays deterministic. The interceptor declares `mode: "active"` instead of being added to each host mode: renaming changes no claim and no source, so there is nothing to watch in audit mode first, and labels from two tool calls should never be delivered unprefixed.
- Prefixes come from a keyed counter, in `src/citation-prefixes.ts`. Each scope holds a random 32-byte key from `node:crypto` and a counter. The prefix of a tool call is its counter value run through a permutation of all 36^4 prefixes, keyed by the scope's key: a 10-round Feistel network with HMAC-SHA256 rounds, cycle-walked into range. So the first 1,679,616 tool calls in a scope get distinct prefixes, no one without the key can tell which prefix comes next, and the state stays one key and one number.
- The demo's host is one scope, and `src/gateway.ts` gives each client connection its own. `src/audit-cli.ts` is a new host for each tool call, so the mod keeps the session's key and counter in its state. It reserves the next counter value before it runs the CLI, so calls that overlap get different values, and passes the key and the value on stdin. The key never reaches the model or the UI.

Limits: four characters of `[a-z0-9]` give 1,679,616 prefixes in a scope. A scope that has used them all refuses further tool calls, since every later prefix would repeat an earlier one. Without the key, a server can guess another tool call's prefix only by chance. The prefix is not a cryptographic commitment. A guess matters only for text the rewrite skips, since every label a server sends is prefixed again. The host trusts its Interceptor Server to apply the prefix it sends. Lookalike text in prose, code, or escaped brackets is not rewritten, since it is not a label. Two tool calls that cite the same URL still get two labels; nothing merges them. A label longer than 994 characters would pass CommonMark's 999-character limit once prefixed, and stop being a label.

## What the demo shows

1. `population`: sound citations in the SEP's three link forms, one block-level citation, one bound by `pointer` to a figure in `structuredContent`, and a county density map on Wikimedia Commons with its own license, author, and thumbnail. Everything passes.
2. `unemployment` in audit mode: two sound citations and four flawed ones (a figure the dataset does not contain, an entry with no `id`, `name`, or `url`, a private staging URL, and a share-alike dataset with nobody to credit). The text also has a `[c3]` marker with no citation, which is a warning. Findings are logged and the result is delivered unchanged.
3. The same call with the filter promoted to `active`. Three citations are stripped. The share-alike one is delivered flagged.
4. The same call with three validators also promoted to `active`. The result is blocked with `-32602`.
5. `inflation`: no citations, delivered with a warning.
6. A client that declares no citation support gets the text and no citations in `_meta`. With `PORTAL_REQUIRE_RENDER=1` the portal refuses it with a tool error.
7. That client calls through `src/gateway.ts`, which runs the audit for it. `strip` mode returns the stripped text and `block` mode returns `-32602`.
8. Two tool calls in one session: `population`, then `unemployment`, on the same host. Both servers' results cite `[c1]`, and they are delivered under two prefixes, each with its own destination.

Every delivered result, in every scenario, has its labels under the tool call's prefix. The prefixes differ on each run, since the key is random. `CITATION_PREFIX_SEED=<any string> npm run demo` makes the demo's own host derive its key from the seed with SHA-256, so two runs can be compared. The gateway in scenario 7 always makes a random key, so the demo prints its prefix as `****`.

Each citation ends the audit `passed`, `flagged` (an error, not removed), or `stripped`. Only an `error` finding flags, strips, or blocks. A passed citation that quotes its source is shown as `verified` or, when the auditor has no copy of the source, `unverified`.

## Through a gateway

`src/gateway.ts` is an MCP server that runs the host for every `tools/call`, so any MCP client gets audited text with no mod. `GATEWAY_MODE` is `audit`, `strip` (default), or `block`. Findings go to stderr.

```
claude --mcp-config gateway.mcp.json --strict-mcp-config
```

The gateway passes the citations on only to a client that declares support, so it cannot make a client draw them.

## In Claude Code

`mods/citation-audit` makes Claude Code the host and draws the audited citations in the terminal. It also gives the model a `citation_details` tool that looks up a citation's license, credit, quoted row, dates, and thumbnail by label, from the audit. See [its README](mods/citation-audit/README.md).

![Claude Code in strip mode: the statistics call with its audited citations under it, the model's answer, and the band above the prompt. Two citations passed, three were stripped, and one is flagged.](docs/screenshots/strip.png)

## Where the demo differs from the SEPs

The main differences and their reasons are in [docs/sep-divergences.md](docs/sep-divergences.md). The smaller ones:

- `citation-url-policy` and `citation-license` are deployment policies. SEP-3094 restricts only what a client fetches automatically, and does not mention licenses. `license` is a schema.org property outside the SEP's subset, read here as a string.
- `citation-url-policy` does not resolve DNS names.
- A timed-out interceptor returns `-32000` on time, but its check keeps running. SEP-2624 requires cancelling it.
- SEP-2624 shows `lastValidPayload` in its mutation error and does not define it. The demo puts the original payload there, because mutations must be atomic.
- The result schemas require `interceptor`, `type`, and `phase`, as the SEP-2624 interfaces do. The SEP's example responses omit them.
- The demo does not read an interceptor's `compat`, or a validation result's `suggestions` or `signature`.
- The filter's own run of the three checks uses their default severities.
- `mcp:annotations.lastModified` carries CKAN's date for the data's last update, with no time. The SEP's JSON-LD context types it `xsd:dateTime`.
- `@context` is ignored. Every citation is read in the default MCP format.
- `failOpen` and hook narrowing in `src/invoker.ts`, and the timeout in `src/interceptor-server.ts`, are implemented but never triggered by the demo. Mutator ordering is: the filter runs before `citation-namespace`.
- `src/markdown-links.ts` parses the text as CommonMark, with no GFM extensions: a bare URL or raw HTML link is not checked. It also counts a `[c1]` marker that has no definition, which CommonMark treats as literal text, so the binding check can warn about it.

## Open questions

### Showing citations

- The model sees the markers and links but not the citation details. Is that enough for it to cite well, or should the host pass some details on? The mod tries one answer: a `citation_details` tool the model can call with labels, answered from the host's audit and not from the server, with no URL for a removed citation.
- The host makes labels unique per tool call by prefixing them, which neither SEP asks for. Should the SEP say that `id` is scoped to one result and leave the rest to hosts, or should servers make ids globally unique? And when two tool calls cite the same URL, should the host merge their labels?
- If the model's answer leaves out a marker, does a client that said it shows citations still have to show that one?
- Should a server send citations to a client that did not say it supports them? SEP-3094 says it should omit them. Nothing in the MCP specification stops a server putting them in `_meta`.
- Should each citation also be an MCP resource, so a host or model can read what it cites on demand? The server could then return the source in a form an agent can use, such as the text of a scanned PDF after OCR, or a table's rows in place of its web page.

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
