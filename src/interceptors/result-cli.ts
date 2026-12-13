// Audits a tool result the host already has, and prints an AuditReport with the
// result to deliver as JSON. The invocation log goes to stderr. The fast-agent
// hook in fast-agent/ runs this for each `statistics` result.
//
//   tsx src/interceptors/result-cli.ts strip < result.json
import { text } from 'node:stream/consumers';

import { auditResult, invocationLog, MODES, report, startAuditor, type AuditMode } from './host.ts';
import type { CitedToolResult } from '../citations/types.ts';

const mode = (process.argv[2] ?? 'audit') as AuditMode;
if (!(mode in MODES)) {
    console.error(`unknown mode "${mode}": expected ${Object.keys(MODES).join(', ')}`);
    process.exit(2);
}

const result = JSON.parse(await text(process.stdin)) as CitedToolResult;
const auditor = await startAuditor();
try {
    const audit = await auditResult(auditor, result, MODES[mode]);
    for (const line of invocationLog(audit)) console.error(`[result-cli] ${line}`);
    console.log(JSON.stringify({ ...report(audit, mode), ...(audit.delivered && { delivered: audit.delivered }) }));
} finally {
    await auditor.interceptorServer.close();
}
