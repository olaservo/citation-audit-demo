import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { PREFIX_ALPHABET } from '../src/citation-namespace.ts';
import { checkIndex, encodePrefix, KEY_BYTES, keyFromSeed, newPrefixKey, PREFIX_SPACE, PrefixAllocator, PrefixPermutation } from '../src/citation-prefixes.ts';
import { callAndAudit, closeHost, startHost } from '../src/host.ts';

const KEY = keyFromSeed('test');
const PREFIX = /^[a-z0-9]{4}$/;

test('the prefix space is 36^4, and prefixes are four base-36 digits padded with a', () => {
    assert.equal(PREFIX_SPACE, 1_679_616);
    assert.equal(PREFIX_ALPHABET, 'abcdefghijklmnopqrstuvwxyz0123456789');
    assert.equal(encodePrefix(0), 'aaaa');
    assert.equal(encodePrefix(1), 'aaab');
    assert.equal(encodePrefix(36), 'aaba');
    assert.equal(encodePrefix(PREFIX_SPACE - 1), '9999');
});

test('the permutation is a bijection over the whole prefix space, with cycle-walking keeping it in range', () => {
    const permutation = new PrefixPermutation(KEY);
    const seen = new Uint8Array(PREFIX_SPACE);
    for (let i = 0; i < PREFIX_SPACE; i++) {
        const value = permutation.at(i);
        if (!(value >= 0 && value < PREFIX_SPACE) || seen[value]) assert.fail(`index ${i} maps to ${value}, out of range or repeated`);
        seen[value] = 1;
    }
    // Every value was hit exactly once, so every encoded prefix is distinct and well formed.
    assert.equal(seen.reduce((sum, hit) => sum + hit, 0), PREFIX_SPACE);
    for (const i of [0, 1, 2, 1000, PREFIX_SPACE - 1]) assert.match(permutation.prefixAt(i), PREFIX);
});

test('the same key gives the same sequence, and different keys give different ones', () => {
    const first = (key: Uint8Array) => Array.from({ length: 50 }, (_, i) => new PrefixPermutation(key).prefixAt(i));
    assert.deepEqual(first(KEY), first(keyFromSeed('test')));
    assert.notDeepEqual(first(KEY), first(keyFromSeed('other')));
    assert.notDeepEqual(first(newPrefixKey()), first(newPrefixKey()));
    // The counter is not visible in the output.
    assert.notDeepEqual(first(KEY), Array.from({ length: 50 }, (_, i) => encodePrefix(i)));
});

test('a key must be 32 bytes, and an index a whole number in range', () => {
    assert.equal(newPrefixKey().length, KEY_BYTES);
    assert.equal(keyFromSeed('x').length, KEY_BYTES);
    assert.throws(() => new PrefixPermutation(new Uint8Array(16)), /32 bytes, not 16/);
    for (const index of [-1, 1.5, Number.NaN, '3']) assert.throws(() => checkIndex(index), /whole number/);
    assert.throws(() => checkIndex(PREFIX_SPACE), /exhausted/);
    assert.doesNotThrow(() => checkIndex(PREFIX_SPACE - 1));
});

test('an allocator counts up, and fails clearly once the scope has used every prefix', () => {
    const allocator = new PrefixAllocator(KEY);
    const permutation = new PrefixPermutation(KEY);
    assert.deepEqual([allocator.take(), allocator.take()], [permutation.prefixAt(0), permutation.prefixAt(1)]);
    assert.equal(allocator.issued, 2);

    const last = new PrefixAllocator(KEY, PREFIX_SPACE - 1);
    assert.equal(last.take(), permutation.prefixAt(PREFIX_SPACE - 1));
    assert.throws(() => last.take(), /citation prefixes exhausted: all 1679616 in this scope are used/);
    // A failed take does not move the counter.
    assert.equal(last.issued, PREFIX_SPACE);
    assert.match(new PrefixAllocator().take(), PREFIX);
});

test('a host gives sequential and overlapping calls distinct prefixes, in counter order', async () => {
    const host = await startHost(undefined, { prefixes: new PrefixAllocator(KEY) });
    try {
        const sequential = [];
        for (const topic of ['inflation', 'population']) sequential.push((await callAndAudit(host, 'statistics', { topic })).prefix);
        const overlapping = await Promise.all(['inflation', 'population', 'unemployment', 'inflation'].map(topic => callAndAudit(host, 'statistics', { topic })));
        const prefixes = [...sequential, ...overlapping.map(audit => audit.prefix)];
        assert.equal(new Set(prefixes).size, 6);
        // Prefixes are taken before the first await, so they follow the order the calls started.
        const permutation = new PrefixPermutation(KEY);
        assert.deepEqual(prefixes, [0, 1, 2, 3, 4, 5].map(i => permutation.prefixAt(i)));
        assert.equal(host.prefixes.issued, 6);

        // A caller's own allocator, as the gateway passes one per connection, leaves the host's alone.
        const connection = new PrefixAllocator(keyFromSeed('connection'));
        const audit = await callAndAudit(host, 'statistics', { topic: 'inflation' }, {}, connection);
        assert.equal(audit.prefix, new PrefixPermutation(keyFromSeed('connection')).prefixAt(0));
        assert.equal(host.prefixes.issued, 6);
    } finally {
        await closeHost(host);
    }
});

/** Runs src/audit-cli.ts with `input` on stdin. */
function cli(input: unknown): Promise<{ code: number; stdout: string; stderr: string }> {
    return new Promise(resolve => {
        const child = execFile(
            process.execPath,
            ['--import', 'tsx', fileURLToPath(new URL('../src/audit-cli.ts', import.meta.url)), 'audit'],
            (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr })
        );
        child.stdin!.end(JSON.stringify(input));
    });
}

test('the CLI makes a key on the first call, and uses the key and index it is given after that', async () => {
    const call = { name: 'statistics', arguments: { topic: 'unemployment' } };
    const first = await cli(call);
    assert.equal(first.code, 0, first.stderr);
    const report = JSON.parse(first.stdout);
    assert.match(report.prefixKey, /^[0-9a-f]{64}$/);
    assert.equal(report.prefix, new PrefixPermutation(Buffer.from(report.prefixKey, 'hex')).prefixAt(0));

    const second = await cli({ ...call, prefixKey: report.prefixKey, prefixIndex: 1 });
    assert.equal(second.code, 0, second.stderr);
    const next = JSON.parse(second.stdout);
    assert.equal(next.prefix, new PrefixPermutation(Buffer.from(report.prefixKey, 'hex')).prefixAt(1));
    // The caller has the key, so it is not printed again, and it is never in the content.
    assert.equal(next.prefixKey, undefined);
    for (const output of [first.stdout, second.stdout]) {
        assert.ok(!JSON.stringify(JSON.parse(output).content).includes(report.prefixKey));
        assert.ok(!JSON.stringify({ ...JSON.parse(output), prefixKey: undefined }).includes(report.prefixKey));
    }
});

test('the CLI refuses a bad key or index, and an exhausted counter, with one line', async () => {
    const call = { name: 'statistics', arguments: { topic: 'inflation' } };
    const key = Buffer.from(KEY).toString('hex');
    for (const [input, message] of [
        [{ ...call, prefixKey: 'abc' }, /prefixKey must be 64 lowercase hex digits/],
        [{ ...call, prefixIndex: 2 }, /prefixIndex needs the prefixKey/],
        [{ ...call, prefixKey: key, prefixIndex: -1 }, /whole number/],
        [{ ...call, prefixKey: key, prefixIndex: PREFIX_SPACE }, /citation prefixes exhausted/]
    ] as const) {
        const ran = await cli(input);
        assert.equal(ran.code, 2);
        assert.match(ran.stderr.trim().split('\n').pop()!, message);
    }
});
