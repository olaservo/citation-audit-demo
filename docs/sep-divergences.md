# Where the demo differs from the SEPs, and why

The demo follows SEP-3094 (citations) at 109bbfe and SEP-2624 (interceptors) at 07c89a2. SEP-3094 was closed on 2026-11-08 after a maintainer asked that it go through a working group as an extension, so the demo treats its design as open.

## SEP-3094

| The SEP | The demo | Why |
| --- | --- | --- |
| Citations are a new top-level field on the tool result. | Citations go in the result's `_meta`. | `_meta` works today with no schema change. It also survives the [proposed new result shape](https://github.com/modelcontextprotocol/core-primitives-wg/pull/3). The SEP's author [raised it as an option](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/3094#issuecomment-6401849044). |
| (Not covered.) | Citations are not attached to individual content blocks. | The proposed result shape replaces `content` and `structuredContent` with one `result` value. |
| Clients declare support with a top-level `citations` capability. | Clients declare an extension. | The SDK drops capabilities it does not know, and the maintainers want citations to be an extension. |
| Each citation can say whether it is for the user or the model (`audience`). | No `audience`. | Few clients act on it, and the proposed result shape removes it from tool results. The demo decides by placement: markers in the text are for the model, citation details in `_meta` are for the host. |
| A citation is tied to a claim by a markdown link in the text. | Also allows `pointer`, a JSON Pointer to a value in the result. | Structured data has no text to put a link in. |
| No license field. | Reads `license`, and the portal can refuse a client that won't show citations. | Open data licenses often require credit. This was the use case the Open Knowledge Foundation raised. |
| No uniqueness rule for `id`, and nothing about ids across results. | The host rewrites the labels and every `id` in a result under a prefix for the tool call, unique in the session and unpredictable without the host's key, and keeps the visible text: `[c1]` becomes `[c1][k3f9-c1]`, and `[c1]: url` becomes `[k3f9-c1]: url`. | Two results in one session can both cite `[c1]` for different sources. Call-scoped labels are a host and interceptor convention, not part of either SEP. See "Call-scoped labels" in the [README](../README.md#call-scoped-labels). |

## SEP-2624

| The SEP | The demo | Why |
| --- | --- | --- |
| Does not say what an interceptor receives for a response. | Sends the whole tool result, including `_meta`. | The checks compare the text with the citations in `_meta`, so they need both. |
| Shows error paths as dotted names. | Uses paths like `_meta["io.github.olaservo/citations"][2].url`. | The key contains dots and a slash. |
| A mutator cannot see what the validators found. | The filter runs the checks again itself. | It has no other way to know which citations failed. |
| (Not covered.) | `citation-namespace` gets a fresh `config` on every tool call, holding the prefix the host gave it. It declares `mode: "active"`, so it applies even when the host leaves the other interceptors in audit mode. | The key stays on the host's side of the trust boundary, and the Interceptor Server stays deterministic. Renaming changes no claim or source, so there is nothing to shadow first. |

## Does the model see `_meta`?

The MCP specification does not say. The [MCP Apps specification](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx) describes a tool result's `_meta` as "not intended for model context", and SEP-3094 allows a client to pass citations to the model. The demo's host does not pass them.

Claude Code 2.1.322, 2.1.323, and 2.1.325 keep a result's `_meta` in the session record and do not show it to the model. An unknown top-level field is dropped. Details are in the [mod README](../mods/citation-audit/README.md).
