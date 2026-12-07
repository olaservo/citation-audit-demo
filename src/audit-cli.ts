// Calls one tool on the portal server, audits the result, and prints an
// AuditReport as JSON. The Claude Code mod in mods/citation-audit runs this
// for each `statistics` call.
//
//   echo '{"name":"statistics","arguments":{"topic":"unemployment"},"prefixKey":"<64 hex digits>","prefixIndex":3}' | tsx src/audit-cli.ts strip
//
// Each run is a fresh host, so the caller keeps the session's prefix
// allocator: a key, as 64 hex digits, and the counter value for this call,
// which it reserves before the run so two calls never share one. With no
// `prefixKey`, the run makes a key with node:crypto, uses counter value 0,
// and adds the key to its output as `prefixKey` for the caller to keep. That
// field is for the caller alone: it is not in the content or the report.
import { text } from 'node:stream/consumers';

import { checkIndex, KEY_BYTES, newPrefixKey, PrefixAllocator } from './citation-prefixes.ts';
import { callAndAudit, closeHost, MODES, report, startHost, type AuditMode } from './host.ts';

const mode = (process.argv[2] ?? 'audit') as AuditMode;
if (!(mode in MODES)) {
    console.error(`unknown mode "${mode}": expected ${Object.keys(MODES).join(', ')}`);
    process.exit(2);
}

const call = JSON.parse(await text(process.stdin)) as {
    name: string;
    arguments?: Record<string, unknown>;
    prefixKey?: unknown;
    prefixIndex?: unknown;
};
const { prefixKey, prefixIndex = 0 } = call;
if (prefixKey !== undefined && (typeof prefixKey !== 'string' || !new RegExp(`^[0-9a-f]{${KEY_BYTES * 2}}$`).test(prefixKey))) {
    console.error(`prefixKey must be ${KEY_BYTES * 2} lowercase hex digits`);
    process.exit(2);
}
if (prefixKey === undefined && call.prefixIndex !== undefined) {
    console.error('prefixIndex needs the prefixKey it counts under');
    process.exit(2);
}
try {
    checkIndex(prefixIndex);
} catch (error) {
    console.error((error as Error).message);
    process.exit(2);
}
const key = prefixKey === undefined ? newPrefixKey() : Buffer.from(prefixKey, 'hex');
const prefixes = new PrefixAllocator(key, prefixIndex as number);

const host = await startHost(undefined, { prefixes });
try {
    const audit = await callAndAudit(host, call.name, call.arguments ?? {}, MODES[mode]);
    const output = { ...report(audit, mode), ...(prefixKey === undefined && { prefixKey: Buffer.from(key).toString('hex') }) };
    console.log(JSON.stringify(output));
} finally {
    await closeHost(host);
}
