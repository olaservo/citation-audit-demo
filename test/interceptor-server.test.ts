import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import type { Client } from '@modelcontextprotocol/client';

import { CITATIONS_META_KEY } from '../src/citations/types.ts';
import { connect } from '../src/interceptors/host.ts';
import { ValidationResultSchema } from '../src/interceptors/types.ts';

let server: Client;
before(async () => {
    server = await connect('./interceptor-server.ts');
});
after(() => server.close());

/** A result with `count` citations, each bound to a marker. */
function cited(count: number) {
    const citations = Array.from({ length: count }, (_, i) => ({ id: `c${i}`, url: `https://example.com/${i}` }));
    const text = [...citations.map(c => `Claim [${c.id}].`), '', ...citations.map(c => `[${c.id}]: ${c.url}`)].join('\n');
    return { content: [{ type: 'text', text }], _meta: { [CITATIONS_META_KEY]: citations } };
}

const invoke = (name: string, payload: unknown, timeoutMs?: number) =>
    server.request(
        { method: 'interceptor/invoke', params: { name, event: 'tools/call', phase: 'response', payload, ...(timeoutMs !== undefined && { timeoutMs }) } },
        ValidationResultSchema
    );

test('a synchronous check that runs past timeoutMs is cancelled with -32000', async () => {
    await assert.rejects(invoke('citation-binding', cited(20_000), 5), (error: { code?: number; data?: unknown }) => {
        assert.equal(error.code, -32000);
        assert.deepEqual(error.data, { interceptor: 'citation-binding', timeoutMs: 5, phase: 'response' });
        return true;
    });
});

test('a check within timeoutMs returns its result, and the server still answers after a timeout', async () => {
    const result = await invoke('citation-binding', cited(1), 10_000);
    assert.equal(result.valid, true);
});

test('a message about a citation starts with its label and name', async () => {
    const payload = {
        content: [{ type: 'text', text: 'Claim [c1].' }],
        _meta: { [CITATIONS_META_KEY]: [{ id: 'c1', name: 'Rents (staging)', url: 'http://example.com/rents' }, { url: 'http://example.com/other' }] }
    };
    const { messages } = await invoke('citation-url-policy', payload);
    assert.deepEqual(
        messages?.map(message => message.message),
        [
            '[c1] "Rents (staging)": scheme "http" is not in the allow-list (https): http://example.com/rents',
            '[#1]: scheme "http" is not in the allow-list (https): http://example.com/other'
        ]
    );
});
