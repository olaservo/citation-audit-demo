// Audits one tool result and prints an AuditReport as JSON. The invocation
// log goes to stderr. The Claude Code mod in mods/citation-audit and the
// fast-agent hook in fast-agent/ run it.
//
//   echo '{"result":{"content":[...],"_meta":{...}}}' | tsx src/interceptors/audit-cli.ts strip
import { text } from 'node:stream/consumers';

import type { CitedToolResult } from '../citations/types.ts';
import { auditResult, invocationLog, report, startAuditor } from './host.ts';
import { MODES, parseMode } from './modes.ts';

const mode = parseMode(process.argv[2] ?? 'audit', 'mode');
const { result } = JSON.parse(await text(process.stdin)) as { result: CitedToolResult };

const auditor = await startAuditor();
try {
    const audit = await auditResult(auditor, result, MODES[mode]);
    for (const line of invocationLog(audit)) console.error(`[audit-cli] ${line}`);
    console.log(JSON.stringify(report(audit, mode)));
} finally {
    await auditor.interceptorServer.close();
}
