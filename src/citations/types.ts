// The citation payload: SEP-3094 citations, carried in a tool result's `_meta`.

// SEP-3094 puts `citations` at the top level of clientCapabilities. The SDK
// drops capability keys it does not know, so the demo declares it as an
// extension capability with the same value. The id is a stand-in under the
// author's own prefix until a working group names the extension, since
// `io.modelcontextprotocol/` is reserved for MCP.
export const CITATIONS_EXTENSION = 'io.github.olaservo/citations';

// SEP-3094 citation: the commonly used subset of schema.org CreativeWork.
export interface Citation {
    id?: string;
    name?: string;
    url?: string;
    /** A JSON Pointer (RFC 6901) to the part of the result the citation supports. Not in SEP-3094. */
    pointer?: string;
    text?: string;
    description?: string;
    thumbnailUrl?: string;
    datePublished?: string;
    author?: unknown;
    publisher?: unknown;
    /** schema.org CreativeWork `license`: a URL or a name. Not in the SEP's subset. */
    license?: string;
    display?: 'embedded' | 'external' | 'auto';
    /** SEP-3094 also puts `audience` here. The demo leaves it out. */
    'mcp:annotations'?: { priority?: number; lastModified?: string };
}

// The `_meta` key of a tools/call result that holds its citations. SEP-3094
// proposes a top-level `citations` field. The demo follows the alternative
// its author raised: `_meta`, read by interceptors.
export const CITATIONS_META_KEY = CITATIONS_EXTENSION;

/** The path of the citations in a result, for validation messages. */
export const CITATIONS_PATH = `_meta["${CITATIONS_META_KEY}"]`;

// A tools/call result carrying citations. This is the payload the citation
// interceptors receive on the response phase. `content` is what the model
// reads. `_meta` stays with the host.
export interface CitedToolResult {
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: unknown;
    _meta?: Record<string, unknown>;
}

/** The text the model reads. In the current result shape that is the text blocks of `content`. */
export function textOf(result: CitedToolResult): string {
    return (Array.isArray(result.content) ? result.content : [])
        .filter(block => block.type === 'text' && typeof block.text === 'string')
        .map(block => block.text)
        .join('\n\n');
}

/** The result with each piece of that text rewritten. */
export function mapText(result: CitedToolResult, rewrite: (text: string) => string): CitedToolResult {
    if (!Array.isArray(result.content)) return result;
    return {
        ...result,
        content: result.content.map(block => (block.type === 'text' && typeof block.text === 'string' ? { ...block, text: rewrite(block.text) } : block))
    };
}

/** The value at the citations key, which may be malformed. */
export function citationsOf(result: CitedToolResult): unknown {
    return result._meta?.[CITATIONS_META_KEY];
}

/** The result with its citations replaced, or removed when `citations` is undefined. Other `_meta` keys are kept. */
export function withCitations(result: CitedToolResult, citations?: unknown[]): CitedToolResult {
    const { _meta, ...rest } = result;
    const { [CITATIONS_META_KEY]: _dropped, ...meta } = _meta ?? {};
    if (citations !== undefined) meta[CITATIONS_META_KEY] = citations;
    return Object.keys(meta).length > 0 ? { ...rest, _meta: meta } : rest;
}
