import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { checkBinding, stripBadCitations } from '../src/citation-checks.ts';
import { NAMESPACE_INTERCEPTOR, namespaceCitations, namespaceLabel, uncitedMarkerLabel } from '../src/citation-namespace.ts';
import { keyFromSeed, PrefixAllocator, PrefixPermutation } from '../src/citation-prefixes.ts';
import { callAndAudit, closeHost, connect, MODES, report, startHost, type Host } from '../src/host.ts';
import type { ValidationOutcome } from '../src/invoker.ts';
import { normalizeLabel, parseLinks, relabel } from '../src/markdown-links.ts';
import { CITATIONS_META_KEY, citationsOf, textOf, type Citation, type CitedToolResult } from '../src/types.ts';

const URL_A = 'https://example.com/a';
const URL_B = 'https://example.com/b';
const FENCE = '```';
const text = (value: string) => [{ type: 'text', text: value }];
const meta = <T>(citations: T) => ({ [CITATIONS_META_KEY]: citations });
const prefixed = (label: string) => namespaceLabel('k3f9', label);
const ids = (result: Parameters<typeof citationsOf>[0]) => (citationsOf(result) as Citation[]).map(citation => citation.id);

test('relabel rewrites every link form, keeps the visible text, and each new label resolves to the original destination', () => {
    const before = [
        'Marker [c1], full [the text][C2], collapsed [c3][], image ![chart][c1], none [c9].',
        `Multi-line [Foo\n  Bar] and escaped [a\\]b].`,
        '',
        `[c1]: ${URL_A}`,
        `[c2]: <${URL_B}> "title"`,
        `> [c3]: ${URL_A}`,
        `[foo bar]: ${URL_B}`,
        `[a\\]b]: ${URL_A}`
    ].join('\n');
    const after = relabel(before, prefixed);
    assert.equal(
        after,
        [
            'Marker [c1][k3f9-c1], full [the text][k3f9-c2], collapsed [c3][k3f9-c3], image ![chart][k3f9-c1], none [c9][k3f9-c9].',
            `Multi-line [Foo\n  Bar][k3f9-foo bar] and escaped [a\\]b][k3f9-a\\]b].`,
            '',
            `[k3f9-c1]: ${URL_A}`,
            `[k3f9-c2]: <${URL_B}> "title"`,
            `> [k3f9-c3]: ${URL_A}`,
            `[k3f9-foo bar]: ${URL_B}`,
            `[k3f9-a\\]b]: ${URL_A}`
        ].join('\n')
    );
    const original = parseLinks(before);
    const rewritten = parseLinks(after);
    assert.equal(rewritten.definitions.size, original.definitions.size);
    for (const [label, url] of original.definitions) assert.equal(rewritten.definitions.get(prefixed(label)), url, label);
    assert.deepEqual([...rewritten.markers], [...original.markers].map(prefixed));
    assert.deepEqual(rewritten.inline, original.inline);
});

test('relabel leaves code spans, fenced and indented code, HTML, escapes, and inline links alone', () => {
    const before = `A [c1], \`[c1]\`, \\[c1\\], [inline](${URL_B}).\n\n${FENCE}\n[c1]: ${URL_B}\n[c1]\n${FENCE}\n\n    [c1]\n\n<div>\n[c1]\n</div>\n\n[c1]: ${URL_A}`;
    const after = relabel(before, prefixed);
    assert.equal(after, before.replace('A [c1]', 'A [c1][k3f9-c1]').replace(`\n[c1]: ${URL_A}`, `\n[k3f9-c1]: ${URL_A}`));
});

test('a hostile pre-prefixed label is prefixed again, and labels map case-insensitively', () => {
    const result = {
        content: text(`Mine [abcd-c1]. Upper [C1] and lower [c1].\n\n[abcd-c1]: ${URL_B}\n[c1]: ${URL_A}`),
        _meta: meta([{ id: 'C1' }, { id: 'abcd-c1' }])
    };
    const { result: out } = namespaceCitations(result, { prefix: 'k3f9' });
    assert.equal(textOf(out), `Mine [abcd-c1][k3f9-abcd-c1]. Upper [C1][k3f9-c1] and lower [c1][k3f9-c1].\n\n[k3f9-abcd-c1]: ${URL_B}\n[k3f9-c1]: ${URL_A}`);
    assert.deepEqual(ids(out), ['k3f9-c1', 'k3f9-abcd-c1']);
    assert.equal(normalizeLabel('K3F9-C1'), 'k3f9-c1');
});

test('a marker with a definition or a citation is rewritten, and duplicate ids share a label', () => {
    const result = {
        content: text(`One [c1]. Dangling [c7]. Undefined [c5]. Again [c1][].\n\n[c1]: ${URL_A}\n[c7]: ${URL_B}`),
        _meta: meta([{ id: 'c1' }, { id: 'c1', url: URL_B }, { id: 'c5', url: URL_B }])
    };
    const { result: out, blocks, ids: count } = namespaceCitations(result, { prefix: 'k3f9' });
    assert.equal(
        textOf(out),
        `One [c1][k3f9-c1]. Dangling [c7][k3f9-c7]. Undefined [c5][k3f9-c5]. Again [c1][k3f9-c1].\n\n[k3f9-c1]: ${URL_A}\n[k3f9-c7]: ${URL_B}`
    );
    assert.deepEqual(ids(out), ['k3f9-c1', 'k3f9-c1', 'k3f9-c5']);
    assert.deepEqual([blocks, count], [1, 3]);
});

test('a marker with no definition and no citation is left as sent, unless it looks prefixed', () => {
    const result = {
        content: [...text(`One [c1]. Orphan [c3], [C3][], [text][c3]. Posing [abcd-c1].`), ...text(`Defined in another block [c8].\n\n[c1]: ${URL_A}\n[c8]: ${URL_B}`)],
        _meta: meta([{ id: 'c1' }])
    };
    const { result: out } = namespaceCitations(result, { prefix: 'k3f9' });
    assert.deepEqual(
        (out.content as Array<{ text: string }>).map(block => block.text),
        [
            'One [c1][k3f9-c1]. Orphan [c3], [C3][], [text][c3]. Posing [abcd-c1][k3f9-abcd-c1].',
            `Defined in another block [c8][k3f9-c8].\n\n[k3f9-c1]: ${URL_A}\n[k3f9-c8]: ${URL_B}`
        ]
    );
});

test('citations bound by name or pointer, block-level ones, and malformed entries keep their fields', () => {
    const entries = [
        { name: 'Named', url: URL_A },
        { name: 'Pointed', pointer: '/structuredContent/x', url: URL_A },
        { url: URL_B },
        { id: 5, name: 'Five' },
        null
    ];
    const result = { content: text(`See [Named](${URL_A}).`), structuredContent: { x: 1 }, _meta: { other: 1, ...meta(entries) } };
    const output = namespaceCitations(result, { prefix: 'k3f9' });
    assert.equal(output.result, result);
    assert.deepEqual([output.blocks, output.ids], [0, 0]);

    // An id on a pointer-bound citation is still a label, so it is rewritten.
    const withId = { content: text('No markers.'), _meta: meta([{ id: 'c1', pointer: '' }]) };
    assert.deepEqual(ids(namespaceCitations(withId, { prefix: 'k3f9' }).result), ['k3f9-c1']);
});

test('namespaceCitations keeps other _meta keys and rejects a malformed prefix', () => {
    const serverInfo = { 'io.modelcontextprotocol/serverInfo': { name: 'portal-server' } };
    const { result } = namespaceCitations({ content: text(`A [c1].\n\n[c1]: ${URL_A}`), _meta: { ...serverInfo, ...meta([{ id: 'c1' }]) } }, { prefix: 'k3f9' });
    assert.deepEqual(result._meta, { ...serverInfo, ...meta([{ id: 'k3f9-c1' }]) });
    for (const prefix of ['K3F9', 'k3f', 'k3f9a', 'k3-9']) assert.throws(() => namespaceCitations({ content: text('x') }, { prefix }));
});

test('namespacing after the filter does not rename stripped citations into the output', async () => {
    const result = {
        content: text(`Good [c1]. Bad [c2].\n\n[c1]: ${URL_A}\n[c2]: https://10.0.0.1/x`),
        _meta: meta([{ id: 'c1' }, { id: 'c2' }])
    };
    const { result: filtered } = await stripBadCitations(result, async () => undefined);
    const { result: out } = namespaceCitations(filtered, { prefix: 'k3f9' });
    assert.equal(textOf(out), `Good [c1][k3f9-c1]. Bad.\n\n[k3f9-c1]: ${URL_A}`);
    assert.deepEqual(ids(out), ['k3f9-c1']);
});

test('report keys rows by prefix and keeps the original key', () => {
    const result = {
        content: text(`One [C1].\n\n[c1]: ${URL_A}`),
        _meta: meta([{ id: 'C1' }, { name: 'Named', url: URL_A }, { url: URL_B }])
    };
    const audit = { prefix: 'k3f9', result, validation: { outcomes: [], blocked: false }, delivered: result };
    const rows = report(audit, 'audit');
    assert.equal(rows.prefix, 'k3f9');
    assert.deepEqual(
        rows.citations.map(row => [row.key, row.originalKey]),
        [
            ['k3f9-c1', 'C1'],
            ['k3f9-Named', 'Named'],
            ['k3f9-#2', '#2']
        ]
    );
    // Without a prefix the key is the original one.
    const plain = report({ ...audit, prefix: undefined }, 'audit');
    assert.equal(plain.prefix, undefined);
    assert.deepEqual(plain.citations.map(row => row.key), ['C1', 'Named', '#2']);
});

test('report names an uncited marker by the label it is delivered under', () => {
    const result = { content: text(`One [c1]. Two [C3]. Three [c4].\n\n[c1]: ${URL_A}\n[c4]: ${URL_B}`), _meta: meta([{ id: 'c1' }]) };
    const { messages, info } = checkBinding(result);
    const outcome = { interceptor: 'citation-binding', result: { valid: true, severity: 'warn', messages, info } } as unknown as ValidationOutcome;
    const audit = { prefix: 'k3f9', result, validation: { outcomes: [outcome], blocked: false }, delivered: result };
    const rows = report(audit, 'audit');
    assert.deepEqual(
        rows.findings.map(finding => finding.message),
        ['marker [c3] has no citation and no link definition, so it renders as literal text', 'marker [k3f9-c4] has no citation']
    );
    // A literal marker is delivered as sent; one with a definition is renamed.
    assert.deepEqual(rows.uncitedMarkers, [
        { label: 'c3', literal: true },
        { label: 'k3f9-c4', literal: false }
    ]);
    assert.equal(uncitedMarkerLabel('k3f9', { label: 'abcd-c3', literal: true }), 'k3f9-abcd-c3');
    // Without a prefix the label is the server's.
    assert.deepEqual(report({ ...audit, prefix: undefined }, 'audit').uncitedMarkers?.map(marker => marker.label), ['c3', 'c4']);
    // With none, the field is absent.
    assert.equal('uncitedMarkers' in report({ ...audit, validation: { outcomes: [], blocked: false } }, 'audit'), false);
});

test('a tool error runs no interceptor and is passed on without its citations', async () => {
    const error = { isError: true, content: text('Something failed [c1].'), _meta: { other: 1, ...meta([{ id: 'c1', url: 'https://10.0.0.1/x' }]) } };
    const unreachable = () => assert.fail('no interceptor may be invoked for a tool error');
    const fake = {
        portal: { callTool: async () => error },
        interceptorServer: { request: unreachable, callTool: unreachable },
        interceptors: [],
        prefixes: new PrefixAllocator(keyFromSeed('error'))
    } as unknown as Host;
    const audit = await callAndAudit(fake, 'statistics', {}, MODES.block);
    assert.equal(audit.isError, true);
    assert.equal(audit.mutation, undefined);
    assert.deepEqual(audit.delivered, { isError: true, content: error.content, _meta: { other: 1 } });
    assert.deepEqual(report(audit, 'block'), {
        mode: 'block',
        prefix: audit.prefix,
        outcome: 'delivered',
        isError: true,
        content: error.content,
        citations: [],
        findings: []
    });
});

// One real host: the portal server and the Interceptor Server over stdio.
let host: Host;
before(async () => {
    host = await startHost();
});
after(async () => {
    await closeHost(host);
});

test('the namespace mutator runs after the filter, in every mode', async () => {
    const filter = host.interceptors.find(interceptor => interceptor.name === 'citation-filter')!;
    const namespace = host.interceptors.find(interceptor => interceptor.name === NAMESPACE_INTERCEPTOR)!;
    assert.equal(namespace.mode, 'active');
    assert.ok((namespace.priorityHint as number) > (filter.priorityHint as number));

    const audit = await callAndAudit(host, 'statistics', { topic: 'unemployment' }, MODES.strip);
    const { prefix } = audit;
    assert.deepEqual(
        audit.mutation!.outcomes.map(outcome => [outcome.interceptor, outcome.applied]),
        [
            ['citation-filter', true],
            [NAMESPACE_INTERCEPTOR, true]
        ]
    );
    // c2 and c4 were stripped before the rename, so no label of theirs is delivered.
    assert.deepEqual(ids(audit.delivered!), ['c1', 'c5', 'c6'].map(id => `${prefix}-${id}`));
    const delivered = textOf(audit.delivered!);
    assert.doesNotMatch(delivered, /-c2\]|-c4\]/);
    assert.deepEqual([...parseLinks(delivered).definitions.keys()], ['c1', 'c5', 'c6'].map(id => `${prefix}-${id}`));
    // The visible text is the server's, and the orphan marker is left as sent.
    assert.match(delivered, new RegExp(`4\\.8 percent in October 2026 \\[c1\\]\\[${prefix}-c1\\]\\.`));
    assert.match(delivered, /below 4\.5 percent in 2027 \[c3\]\./);

    // Findings on citations report the server's own labels. The orphan marker
    // has no row, so its finding and `uncitedMarkers` name the label as delivered.
    const rows = report(audit, 'strip');
    assert.ok(rows.findings.some(finding => finding.message.startsWith('quoted text does not appear')));
    assert.deepEqual(
        rows.findings.filter(finding => finding.path === 'content' && finding.message.startsWith('marker')).map(finding => finding.message),
        ['marker [c3] has no citation and no link definition, so it renders as literal text']
    );
    assert.deepEqual(rows.uncitedMarkers, [{ label: 'c3', literal: true }]);
    assert.ok(parseLinks(delivered).markers.has(rows.uncitedMarkers![0]!.label));
    // The interceptor's own message is unchanged.
    const binding = audit.validation.outcomes.find(outcome => outcome.interceptor === 'citation-binding')!;
    assert.ok(binding.result!.messages!.some(message => message.message.startsWith('marker [c3] has no citation')));
    assert.deepEqual(
        rows.citations.filter(row => row.originalKey === 'c2' || row.originalKey === 'c1').map(row => [row.key, row.status]),
        [
            [`${prefix}-c1`, 'passed'],
            [`${prefix}-c2`, 'stripped']
        ]
    );

    // In audit mode the filter is a shadow, and the namespace is still applied.
    const shadow = await callAndAudit(host, 'statistics', { topic: 'unemployment' }, MODES.audit);
    assert.deepEqual(
        shadow.mutation!.outcomes.map(outcome => [outcome.interceptor, outcome.applied]),
        [
            ['citation-filter', false],
            [NAMESPACE_INTERCEPTOR, true]
        ]
    );
    assert.deepEqual(ids(shadow.delivered!), ['c1', 'c2', 'c4', 'c5', 'c6', undefined].map(id => id && `${shadow.prefix}-${id}`));
});

test('two calls in one session deliver c1 under different prefixes with different destinations', async () => {
    const population = await callAndAudit(host, 'statistics', { topic: 'population' });
    const unemployment = await callAndAudit(host, 'statistics', { topic: 'unemployment' });
    assert.notEqual(population.prefix, unemployment.prefix);
    assert.match(population.prefix!, /^[a-z0-9]{4}$/);

    const destination = (audit: typeof population) => parseLinks(textOf(audit.delivered!)).definitions.get(`${audit.prefix}-c1`);
    assert.match(destination(population)!, /pea01/);
    assert.match(destination(unemployment)!, /mum01/);
    // Neither result still carries a bare [c1].
    for (const audit of [population, unemployment]) assert.ok(!parseLinks(textOf(audit.delivered!)).definitions.has('c1'));
});

test('every population citation passes, including the Commons map and its thumbnail', async () => {
    const audit = await callAndAudit(host, 'statistics', { topic: 'population' });
    const rows = report(audit, 'audit');
    assert.deepEqual(rows.findings.filter(finding => finding.severity !== 'info'), []);
    assert.deepEqual(rows.citations.filter(row => row.status !== 'passed'), []);
    const map = (citationsOf(audit.delivered!) as Citation[]).find(citation => citation.id === `${audit.prefix}-c3`)!;
    assert.equal(map.thumbnailUrl, 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/2b/Population_density_of_Ireland_counties.png/330px-Population_density_of_Ireland_counties.png');
    assert.deepEqual(rows.citations.find(row => row.key === map.id)!, {
        key: map.id,
        originalKey: 'c3',
        name: 'Population density of Ireland counties (2016)',
        url: 'https://commons.wikimedia.org/wiki/File:Population_density_of_Ireland_counties.png',
        status: 'passed',
        license: 'CC BY-SA 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        credit: 'Austiger',
        author: 'Austiger',
        reasons: [],
        datePublished: '2021-12-21',
        thumbnailUrl: map.thumbnailUrl
    });
});

test('a call the portal rejects as invalid is not audited, through the host or a gateway', async () => {
    const audit = await callAndAudit(host, 'statistics', {}, MODES.strip);
    assert.equal(audit.isError, true);
    assert.deepEqual(audit.validation.outcomes, []);
    assert.match(textOf(audit.delivered!), /^Input validation error/);
    const rows = report(audit, 'strip');
    assert.deepEqual([rows.isError, rows.citations, rows.findings], [true, [], []]);

    const gateway = await connect('./gateway.ts', {}, { GATEWAY_MODE: 'block' });
    try {
        const result = (await gateway.callTool({ name: 'statistics', arguments: {} })) as CitedToolResult;
        assert.equal(result.isError, true);
        assert.match(textOf(result), /^Input validation error/);
    } finally {
        await gateway.close();
    }
});

test('a host started with a key and a counter value gives that prefix', async () => {
    const key = keyFromSeed('host');
    const expected = new PrefixPermutation(key).prefixAt(7);
    const fresh = await startHost(undefined, { prefixes: new PrefixAllocator(key, 7) });
    try {
        const audit = await callAndAudit(fresh, 'statistics', { topic: 'inflation' });
        assert.equal(audit.prefix, expected);
        assert.equal(report(audit, 'audit').prefix, expected);
    } finally {
        await closeHost(fresh);
    }
});
