// Audits one tool result and prints an AuditReport as JSON. The invocation
// log goes to stderr. Given `call`, it first calls the tool on the portal
// server, as a client that declares citations. The Claude Code mod in
// mods/citation-audit sends a call, since a mod cannot read a result's
// `_meta`. The fast-agent hook in fast-agent/ sends the result it already has.
//
//   echo '{"call":{"name":"statistics","arguments":{"topic":"unemployment"}}}' | tsx src/interceptors/audit-cli.ts strip
//   echo '{"result":{"content":[...],"_meta":{...}}}' | tsx src/interceptors/audit-cli.ts strip
import { text } from 'node:stream/consumers';

import type { CitedToolResult } from '../citations/types.ts';
import { auditResult, callAndAudit, closeHost, invocationLog, report, startAuditor, startHost, type Audit } from './host.ts';
import { MODES, parseMode } from './modes.ts';

type Input = { call: { name: string; arguments?: Record<string, unknown> } } | { result: CitedToolResult };

const mode = parseMode(process.argv[2] ?? 'audit', 'mode');
const overrides = MODES[mode];

async function audit(input: Input): Promise<Audit> {
    if ('call' in input) {
        const host = await startHost();
        try {
            return await callAndAudit(host, input.call.name, input.call.arguments ?? {}, overrides);
        } finally {
            await closeHost(host);
        }
    }
    const auditor = await startAuditor();
    try {
        return await auditResult(auditor, input.result, overrides);
    } finally {
        await auditor.interceptorServer.close();
    }
}

const done = await audit(JSON.parse(await text(process.stdin)) as Input);
for (const line of invocationLog(done)) console.error(`[audit-cli] ${line}`);
console.log(JSON.stringify(report(done, mode)));
