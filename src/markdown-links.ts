// Extracts the CommonMark link forms SEP-3094 binds citations with: link
// reference definitions, references (full, collapsed, and shortcut), and
// inline links. The text is parsed by micromark, a CommonMark parser, through
// mdast-util-from-markdown. Code blocks, code spans, and raw HTML are never
// read as links. GFM extensions (footnotes, bare URL autolinks, tables) are
// not enabled.
import type { Definition, Image, ImageReference, Link, LinkReference, Nodes, Root } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { toString } from 'mdast-util-to-string';
import { normalizeIdentifier } from 'micromark-util-normalize-identifier';

export interface ParsedLinks {
    /** Link reference definitions: normalized label -> destination. The first definition of a label wins. */
    definitions: Map<string, string>;
    /** Labels referenced in the text as `[label]`, `[label][]`, or `[text][label]`, defined or not. */
    markers: Set<string>;
    /** Inline links `[text](destination)` and autolinks `<destination>`. `text` is the plain text of the link. */
    inline: Array<{ text: string; url: string }>;
    /** Inline images `![alt](destination)`. A client fetches these without a click. */
    images: Array<{ alt: string; url: string }>;
}

/**
 * CommonMark label matching: strip and collapse spaces, tabs, and line endings,
 * then case fold. This is micromark's normalization, lowercased for display,
 * so it gives the same key as the parser's `identifier`.
 */
export function normalizeLabel(label: string): string {
    return normalizeIdentifier(label).toLowerCase();
}

interface Span {
    start: number;
    end: number;
}

interface Reference extends Span {
    label: string;
    kind: LinkReference['referenceType'];
    image: boolean;
    /** The source of the link text or image description. */
    text: Span;
    /** The source of the label: the last brackets' contents, or the text for a collapsed or shortcut reference. */
    labelSpan: Span;
}

interface Scan {
    definitions: Array<Span & { label: string; url: string; labelSpan: Span }>;
    references: Reference[];
    links: Array<Span & { text: string; url: string; inner: Span }>;
    images: Array<Span & { alt: string; url: string }>;
}

function spanOf(node: Nodes, shift = 0): Span {
    return { start: node.position!.start.offset! - shift, end: node.position!.end.offset! - shift };
}

function walk(node: Nodes, visit: (node: Nodes) => void): void {
    visit(node);
    if ('children' in node) for (const child of node.children) walk(child, visit);
}

function overlaps(a: Span, b: Span): boolean {
    return a.start < b.end && b.start < a.end;
}

// A bracketed run that could be a link label: no unescaped brackets, at most
// 999 characters, not blank. Matches in code too; the parser sorts that out.
const CANDIDATE_LABEL = /\[((?:[^\\[\]]|\\.){1,999})\]/gs;

function referenceOf(node: LinkReference | ImageReference, source: string, shift: number): Reference {
    const span = spanOf(node, shift);
    const raw = source.slice(span.start, span.end);
    const open = node.type === 'imageReference' ? 2 : 1;
    let close = 1;
    if (node.referenceType === 'collapsed') close = 3;
    if (node.referenceType === 'full') close = /\[(?:[^\\[\]]|\\.)*\]$/.exec(raw)![0].length + 1;
    const text = { start: span.start + open, end: span.end - close };
    return {
        ...span,
        label: node.identifier,
        kind: node.referenceType,
        image: node.type === 'imageReference',
        text,
        labelSpan: node.referenceType === 'full' ? { start: text.end + 2, end: span.end - 1 } : text
    };
}

/** The label of a definition starting at `start`: up to the first unescaped `]`. */
function definitionLabel(source: string, start: number): Span {
    let end = start + 1;
    while (source[end] !== ']') end += source[end] === '\\' ? 2 : 1;
    return { start: start + 1, end };
}

/**
 * Parses the text twice. CommonMark only makes `[c1]` a reference when a
 * definition for `c1` exists; otherwise it is literal text. The binding check
 * still needs those markers, to warn that they render as literal text. So the
 * second parse prepends a placeholder definition for every bracketed run that
 * is not already defined, and lets micromark decide which runs are references.
 * That keeps its rules for code, escapes, nesting, and label syntax. A
 * reference from the second parse counts only where the first parse found no
 * link, so the placeholders cannot hide or split a real link.
 */
function scan(source: string): Scan {
    const result: Scan = { definitions: [], references: [], links: [], images: [] };
    const taken: Span[] = [];
    const defined = new Set<string>();

    walk(fromMarkdown(source), node => {
        if (node.type === 'definition') {
            const { identifier, url } = node as Definition;
            const span = spanOf(node);
            result.definitions.push({ ...span, label: identifier, url, labelSpan: definitionLabel(source, span.start) });
            defined.add(identifier);
        } else if (node.type === 'link') {
            const link = node as Link;
            const first = link.children[0];
            const last = link.children.at(-1);
            const span = spanOf(link);
            const inner = first && last ? { start: spanOf(first).start, end: spanOf(last).end } : { start: span.start, end: span.start };
            result.links.push({ ...span, text: toString(link), url: link.url, inner });
            taken.push(span);
        } else if (node.type === 'image') {
            const image = node as Image;
            result.images.push({ ...spanOf(image), alt: image.alt ?? '', url: image.url });
            taken.push(spanOf(image));
        } else if (node.type === 'linkReference' || node.type === 'imageReference') {
            const reference = referenceOf(node as LinkReference | ImageReference, source, 0);
            result.references.push(reference);
            taken.push(reference);
        }
    });

    const placeholders = new Map<string, string>();
    for (const [, raw] of source.matchAll(CANDIDATE_LABEL)) {
        const label = normalizeLabel(raw!);
        if (label && !defined.has(label) && !placeholders.has(label)) placeholders.set(label, `[${raw!.replace(/[\r\n]+/g, ' ')}]: #\n\n`);
    }
    if (placeholders.size === 0) return result;

    const prefix = [...placeholders.values()].join('');
    walk(fromMarkdown(prefix + source), node => {
        if (node.type !== 'linkReference' && node.type !== 'imageReference') return;
        if (node.position!.start.offset! < prefix.length) return;
        const reference = referenceOf(node, source, prefix.length);
        if (!taken.some(span => overlaps(span, reference))) result.references.push(reference);
    });
    result.references.sort((a, b) => a.start - b.start);
    return result;
}

export function parseLinks(text: string): ParsedLinks {
    const { definitions, references, links, images } = scan(text);
    const parsed: ParsedLinks = { definitions: new Map(), markers: new Set(), inline: [], images: [] };
    for (const { label, url } of definitions) if (!parsed.definitions.has(label)) parsed.definitions.set(label, url);
    // An image reference is not a marker: SEP-3094 binds citations with links,
    // and an image is fetched without a click, so it cites nothing.
    for (const reference of references) if (!reference.image) parsed.markers.add(reference.label);
    for (const { text: linkText, url } of links) parsed.inline.push({ text: linkText, url });
    for (const { alt, url } of images) parsed.images.push({ alt, url });
    return parsed;
}

const LINE_ENDING = /\r\n|\r|\n/y;

/**
 * Removes the links bound to stripped citations: every definition of each
 * label, and its markers. Link text is kept as written, so `[*text*][c1]`
 * becomes `*text*`; a shortcut marker `[c1]` goes, with one space before it.
 * An image that referenced a removed definition is replaced by its
 * description. Inline links whose text is one of `names` are unwrapped.
 * Edits are made at the parser's source offsets, so code is never touched.
 */
export function unlink(text: string, labels: Set<string>, names: Set<string>): string {
    const stripped = new Set([...labels].map(normalizeLabel));
    const { definitions, references, links } = scan(text);
    const edits: Array<Span & { insert: string; lines?: boolean }> = [];

    for (const definition of definitions) {
        if (!stripped.has(definition.label)) continue;
        const lineStart = Math.max(text.lastIndexOf('\n', definition.start - 1), text.lastIndexOf('\r', definition.start - 1)) + 1;
        const prefix = text.slice(lineStart, definition.start);
        // Inside a list item, keep the item's marker and remove only the definition.
        if (!/^[ \t>]*$/.test(prefix)) {
            edits.push({ start: definition.start, end: definition.end, insert: '' });
            continue;
        }
        let end = definition.end;
        while (end < text.length && /[ \t]/.test(text[end]!)) end++;
        LINE_ENDING.lastIndex = end;
        end += LINE_ENDING.exec(text)?.[0].length ?? 0;
        edits.push({ start: lineStart, end, insert: '', lines: true });
    }

    for (const reference of references) {
        if (!stripped.has(reference.label)) continue;
        const inner = text.slice(reference.text.start, reference.text.end);
        if (reference.kind === 'shortcut' && !reference.image) {
            edits.push({ start: reference.start - (text[reference.start - 1] === ' ' ? 1 : 0), end: reference.end, insert: '' });
        } else {
            edits.push({ start: reference.start, end: reference.end, insert: inner });
        }
    }

    for (const link of links) {
        if (names.has(link.text)) edits.push({ start: link.start, end: link.end, insert: text.slice(link.inner.start, link.inner.end) });
    }

    if (edits.length === 0) return text;

    // Merge overlapping removals and runs of removed lines, then apply from the
    // end so offsets stay valid.
    edits.sort((a, b) => a.start - b.start || a.end - b.end);
    const merged: typeof edits = [];
    for (const edit of edits) {
        const previous = merged.at(-1);
        if (previous && (edit.start < previous.end || (edit.lines && previous.lines && edit.start === previous.end))) {
            previous.end = Math.max(previous.end, edit.end);
            previous.lines ||= edit.lines;
        } else {
            merged.push({ ...edit });
        }
    }
    let out = text;
    for (const edit of merged.reverse()) {
        let start = edit.start;
        // Removing the last lines of a text with no final line ending: also
        // remove the line ending before them, so none is left dangling.
        if (edit.lines && edit.end === text.length && !/[\r\n]$/.test(text)) {
            const before = /(?:\r\n|\r|\n)$/.exec(text.slice(0, start));
            if (before) start -= before[0].length;
        }
        out = out.slice(0, start) + edit.insert + out.slice(edit.end);
    }
    return out;
}

/**
 * Rewrites link labels: in definitions, in full, collapsed, and shortcut
 * references (markers with no definition included), and in image references,
 * so they keep resolving. `mapping` gets the normalized label and returns the
 * new label, or undefined to leave it. The new label is written as given, so
 * it must be a valid CommonMark label: no unescaped brackets, at most 999
 * characters. The link text is kept as written: a collapsed or shortcut
 * reference becomes a full one, so `[c1]` and `[c1][]` become `[c1][new]`
 * and `![c1]` becomes `![c1][new]`. A shortcut is never followed by a link
 * label, or it would have parsed as a full reference, so the appended label
 * cannot join with what follows. Edits are made at the parser's source
 * offsets, so code, raw HTML, and escaped brackets are never touched.
 */
export function relabel(text: string, mapping: (label: string) => string | undefined): string {
    const { definitions, references } = scan(text);
    const edits: Array<Span & { insert: string }> = [];
    for (const { label, labelSpan } of definitions) {
        const insert = mapping(label);
        if (insert !== undefined) edits.push({ ...labelSpan, insert });
    }
    for (const { label, kind, labelSpan, end } of references) {
        const insert = mapping(label);
        if (insert === undefined) continue;
        if (kind === 'full') edits.push({ ...labelSpan, insert });
        else edits.push({ start: kind === 'collapsed' ? end - 2 : end, end, insert: `[${insert}]` });
    }
    let out = text;
    for (const edit of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + edit.insert + out.slice(edit.end);
    return out;
}
