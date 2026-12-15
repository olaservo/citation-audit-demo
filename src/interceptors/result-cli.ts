// Audits a tool result the host already has, and prints an AuditReport with the
// result to deliver as JSON. The invocation log goes to stderr. The fast-agent
// hook in fast-agent/ runs this for each `statistics` result.
//
//   tsx src/interceptors/result-cli.ts strip < result.json
import { text } from 'node:stream/consumers';

import type { CitedToolResult } from '../citations/types.ts';
import { auditResult, invocationLog, report, startAuditor } from './host.ts';
import { MODES, parseMode } from './modes.ts';

const mode = parseMode(process.argv[2] ?? 'audit', 'mode');

const result = JSON.parse(await text(process.stdin)) as CitedToolResult;
const auditor = await startAuditor();
try {
    const audit = await auditResult(auditor, result, MODES[mode]);
    for (const line of invocationLog(audit)) console.error(`[result-cli] ${line}`);
    console.log(JSON.stringify({ ...report(audit, mode), ...(audit.delivered && { delivered: audit.delivered }) }));
} finally {
    await auditor.interceptorServer.close();
}
