import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Nodes } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { toString } from 'mdast-util-to-string';

import { normalizeLabel, parseLinks, relabel, unlink } from '../src/markdown-links.ts';

const URL_A = 'https://example.com/a';
const EVIL = 'https://evil.example/x';
const FENCE = '```';
/** The parsed links as plain values, for deepEqual. */
const links = (text: string) => {
    const { definitions, markers, inline, images } = parseLinks(text);
    return { definitions: Object.fromEntries(definitions), markers: [...markers], inline, images };
};
const none = { definitions: {}, markers: [], inline: [], images: [] };

test('code blocks, code spans, and HTML blocks hold no links', () => {
    const blocks = [
        `${FENCE}\n[c1]: ${EVIL}\n[docs](https://10.0.0.1/x) [c2]\n${FENCE}`,
        `~~~md\n[c1]: ${EVIL}\n~~~`,
        `Para.\n\n    [c1]: ${EVIL}\n    [c2]`,
        'Use `[c1]` and `[docs](https://10.0.0.1/x)` here.',
        `<div>\n[c1]: ${EVIL}\n[c2]\n</div>`,
        `Claim.\n\n${FENCE}\n[c2]` // an unclosed fence runs to the end
    ];
    for (const text of blocks) assert.deepEqual(links(text), none, text);
});

test('a definition in a fenced block does not shadow the real one', () => {
    const parsed = links(`${FENCE}\n[c1]: ${EVIL}\n${FENCE}\n\nClaim [c1].\n\n[c1]: ${URL_A}`);
    assert.deepEqual(parsed.definitions, { c1: URL_A });
    assert.deepEqual(parsed.markers, ['c1']);
});

test('escaped brackets are literal text', () => {
    assert.deepEqual(links('Not \\[c1\\], not \\[c2], but [c3].').markers, ['c3']);
});

test('in nested brackets only the inner run is a marker', () => {
    assert.deepEqual(links('Text [see [c1]] end.').markers, ['c1']);
    // With no definition for c1, the outer brackets are an inline link and c1 is part of its text.
    assert.deepEqual(links(`Text [see [c1]](${URL_A}) end.`), { ...none, inline: [{ text: 'see [c1]', url: URL_A }] });
    assert.deepEqual(links(`Text [see [c1]](${URL_A}) end.\n\n[c1]: ${URL_A}`).markers, ['c1']);
});

test('definitions count inside block quotes and list items', () => {
    assert.deepEqual(links(`> [c1]: ${URL_A}\n\nClaim [c1].`).definitions, { c1: URL_A });
    assert.deepEqual(links(`- item\n- [c1]: ${URL_A}\n\nClaim [c1].`).definitions, { c1: URL_A });
    assert.deepEqual(links(`1. item\n\n   [c1]: ${URL_A}\n\nClaim [c1].`).definitions, { c1: URL_A });
});

test('image references are not markers, and inline images are listed apart from links', () => {
    const parsed = links(`Chart ![chart][c1], ![c2], and ![plot](https://10.0.0.1/p.png).\n\n[c1]: ${URL_A}`);
    assert.deepEqual(parsed.markers, []);
    assert.deepEqual(parsed.definitions, { c1: URL_A });
    assert.deepEqual(parsed.inline, []);
    assert.deepEqual(parsed.images, [{ alt: 'plot', url: 'https://10.0.0.1/p.png' }]);
});

test('CRLF line endings', () => {
    assert.deepEqual(links(`Claim [c1].\r\n\r\n[c1]: ${URL_A}\r\n[c2]: <${URL_A}> "t"\r\n`), {
        ...none,
        definitions: { c1: URL_A, c2: URL_A },
        markers: ['c1']
    });
});

test('labels match case-insensitively with whitespace collapsed and Unicode case folding', () => {
    const parsed = links(`Claim [Foo\n   BAR] and [ẞ].\n\n[foo bar]: ${URL_A}\n[SS]: ${URL_A}`);
    assert.deepEqual(parsed.definitions, { 'foo bar': URL_A, ss: URL_A });
    assert.deepEqual(parsed.markers, ['foo bar', 'ss']);
    assert.equal(normalizeLabel('  C\t1 '), 'c 1');
    assert.equal(normalizeLabel('ẞ'), normalizeLabel('ss'));
});

test('the first definition of a label wins, wherever the marker is', () => {
    assert.deepEqual(links(`[c1] first.\n\n[c1]: ${URL_A}\n[C1]: ${EVIL}`).definitions, { c1: URL_A });
});

test('destinations in angle brackets, titles in all three forms, and multi-line definitions', () => {
    const parsed = links(
        [
            '[a] [b] [c] [d] [e]',
            '',
            `[a]: <${URL_A}/with space> "double"`,
            `[b]: ${URL_A}/b 'single'`,
            `[c]: ${URL_A}/c (parens)`,
            '[d]:',
            `  ${URL_A}/d`,
            '  "title on its own line"',
            `[e]: ${URL_A}/e#:~:text=foo%20bar,-baz`
        ].join('\n')
    );
    assert.deepEqual(parsed.definitions, {
        a: `${URL_A}/with space`,
        b: `${URL_A}/b`,
        c: `${URL_A}/c`,
        d: `${URL_A}/d`,
        e: `${URL_A}/e#:~:text=foo%20bar,-baz`
    });
});

test('a definition with an unquoted title, or one that would interrupt a paragraph, is not a definition', () => {
    // SEP-3094: an unquoted title invalidates the definition and leaves the marker as literal text.
    assert.deepEqual(links(`Claim [c1].\n\n[c1]: ${URL_A} Unquoted title`), { ...none, markers: ['c1'] });
    assert.deepEqual(links(`Claim [c1].\n[c1]: ${URL_A}`), { ...none, markers: ['c1'] });
});

test('inline links: balanced parentheses, other schemes, and link text with emphasis or code', () => {
    assert.deepEqual(links('[Foo](https://en.wikipedia.org/wiki/Foo_(bar)) and [js](javascript:alert(1)) and [**Bold** `x`](<https://x.org/a b>)').inline, [
        { text: 'Foo', url: 'https://en.wikipedia.org/wiki/Foo_(bar)' },
        { text: 'js', url: 'javascript:alert(1)' },
        { text: 'Bold x', url: 'https://x.org/a b' }
    ]);
});

test('autolinks are inline links, and a bare URL is not a link in CommonMark', () => {
    assert.deepEqual(links('See <https://x.org/a>, <a@b.org>, and https://raw.example/x.').inline, [
        { text: 'https://x.org/a', url: 'https://x.org/a' },
        { text: 'a@b.org', url: 'mailto:a@b.org' }
    ]);
});

test('markers are found with no definition, in each reference form', () => {
    // `[c1][c2]` is one full reference: c1 is its text and c2 its label.
    assert.deepEqual(links('Claim [c1][c2]. Then [c3] [c4]. And [c5][]. And [text][c6].').markers, ['c2', 'c3', 'c4', 'c5', 'c6']);
    assert.deepEqual(links('Claim [c1]. Footnote [^2].').markers, ['c1', '^2']);
});

test('unlink leaves code untouched', () => {
    const before = `Claim [c1]. Use \`[c1]\`.\n\n${FENCE}\n[c1]: ${URL_A}\nClaim [c1].\n${FENCE}\n\n[c1]: ${URL_A}`;
    assert.equal(unlink(before, new Set(['c1']), new Set()), `Claim. Use \`[c1]\`.\n\n${FENCE}\n[c1]: ${URL_A}\nClaim [c1].\n${FENCE}\n`);
});

test('unlink keeps escaped brackets and links of other labels', () => {
    assert.equal(unlink(`A \\[c1\\] [c1] [c2].\n\n[c2]: ${URL_A}`, new Set(['c1']), new Set()), `A \\[c1\\] [c2].\n\n[c2]: ${URL_A}`);
});

test('unlink removes markers with no definition and every definition of a label', () => {
    assert.equal(unlink('A [c9].', new Set(['c9']), new Set()), 'A.');
    assert.equal(unlink(`A [C1].\n\n[c1]: ${URL_A}\n[c1]: ${EVIL}\n[c2]: ${URL_A}`, new Set(['c1']), new Set()), `A.\n\n[c2]: ${URL_A}`);
});

test('unlink handles CRLF, trailing definitions, and a final line ending', () => {
    assert.equal(unlink(`A [c1].\r\n\r\n[c1]: ${URL_A}\r\n[c2]: ${URL_A}`, new Set(['c1']), new Set()), `A.\r\n\r\n[c2]: ${URL_A}`);
    assert.equal(unlink('A [c1] B [c2] C [c3].\n\n[c1]: x\n[c2]: y\n[c3]: z', new Set(['c2', 'c3']), new Set()), 'A [c1] B C.\n\n[c1]: x');
    assert.equal(unlink('A [c1].\n\n[c1]: x\n[c2]: y\n', new Set(['c2']), new Set()), 'A [c1].\n\n[c1]: x\n');
});

test('unlink removes a definition in a block quote, keeps link text as markdown, and unwraps images', () => {
    assert.equal(unlink(`A [c1].\n\n> [c1]: ${URL_A}\n\nB.`, new Set(['c1']), new Set()), 'A.\n\n\nB.');
    assert.equal(unlink(`A [*the* case][c1] and [c1][].\n\n[c1]: ${URL_A}`, new Set(['c1']), new Set()), 'A *the* case and c1.\n');
    assert.equal(unlink(`A ![chart][c1] B.\n\n[c1]: ${URL_A}`, new Set(['c1']), new Set()), 'A chart B.\n');
    assert.equal(unlink(`A [**Named**](${URL_A}) and [Other](${URL_A}).`, new Set(), new Set(['Named'])), `A **Named** and [Other](${URL_A}).`);
});

/** Every reference the parser finds, with its kind, label, and visible text. */
const references = (text: string) => {
    const found: Array<[string, string, string]> = [];
    const walk = (node: Nodes) => {
        if (node.type === 'linkReference' || node.type === 'imageReference') {
            found.push([node.referenceType, node.identifier, node.type === 'imageReference' ? (node.alt ?? '') : toString(node)]);
        }
        if ('children' in node) for (const child of node.children) walk(child);
    };
    walk(fromMarkdown(text));
    return found;
};

test('relabel turns each reference into one full reference that keeps its visible text', () => {
    const k = (label: string) => `k3f9-${label}`;
    const cases: Array<[string, string, Array<[string, string, string]>]> = [
        ['Two [c1] [c2].', 'Two [c1][k3f9-c1] [c2][k3f9-c2].', [['full', 'k3f9-c1', 'c1'], ['full', 'k3f9-c2', 'c2']]],
        ['Collapsed [C1][].', 'Collapsed [C1][k3f9-c1].', [['full', 'k3f9-c1', 'C1']]],
        ['Full [the text][c2].', 'Full [the text][k3f9-c2].', [['full', 'k3f9-c2', 'the text']]],
        ['Image ![c1] and ![alt][c2].', 'Image ![c1][k3f9-c1] and ![alt][k3f9-c2].', [['full', 'k3f9-c1', 'c1'], ['full', 'k3f9-c2', 'alt']]],
        ['Emphasis *[c1]*, then [*c2*].', 'Emphasis *[c1][k3f9-c1]*, then [*c2*][k3f9-*c2*].', [['full', 'k3f9-c1', 'c1'], ['full', 'k3f9-*c2*', 'c2']]],
        ['Escaped [a\\]b].', 'Escaped [a\\]b][k3f9-a\\]b].', [['full', 'k3f9-a\\]b', 'a]b']]],
        ['Not a link [c1](no destination.', 'Not a link [c1][k3f9-c1](no destination.', [['full', 'k3f9-c1', 'c1']]],
        ['A paragraph\n[c1]: is not a definition here.', 'A paragraph\n[c1][k3f9-c1]: is not a definition here.', [['full', 'k3f9-c1', 'c1']]]
    ];
    const definitions = `\n\n[c1]: ${URL_A}\n[c2]: ${URL_A}\n[*c2*]: ${URL_A}\n[a\\]b]: ${URL_A}`;
    const rewritten = `\n\n[k3f9-c1]: ${URL_A}\n[k3f9-c2]: ${URL_A}\n[k3f9-*c2*]: ${URL_A}\n[k3f9-a\\]b]: ${URL_A}`;
    for (const [before, after, parsed] of cases) {
        assert.equal(relabel(before + definitions, k), after + rewritten, before);
        assert.deepEqual(references(after + rewritten), parsed, before);
        assert.equal(parseLinks(after + rewritten).definitions.size, 4, before);
    }
});

test('relabel leaves a reference alone when the mapping does, and a label in code is never a reference', () => {
    const text = `Kept [c3] and [c1]. Code \`[c1]\`.\n\n[c1]: ${URL_A}`;
    assert.equal(
        relabel(text, label => (label === 'c1' ? `k3f9-${label}` : undefined)),
        `Kept [c3] and [c1][k3f9-c1]. Code \`[c1]\`.\n\n[k3f9-c1]: ${URL_A}`
    );
});
