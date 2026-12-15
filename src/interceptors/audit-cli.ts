// Calls one tool on the portal server, audits the result, and prints an
// AuditReport as JSON. The invocation log goes to stderr. The Claude Code mod
// in mods/citation-audit runs this for each `statistics` call.
//
//   echo '{"name":"statistics","arguments":{"topic":"unemployment"}}' | tsx src/interceptors/audit-cli.ts strip
import { text } from 'node:stream/consumers';

import { callAndAudit, closeHost, invocationLog, report, startHost } from './host.ts';
import { MODES, parseMode } from './modes.ts';

const mode = parseMode(process.argv[2] ?? 'audit', 'mode');

const call = JSON.parse(await text(process.stdin)) as { name: string; arguments?: Record<string, unknown> };
const host = await startHost();
try {
    const audit = await callAndAudit(host, call.name, call.arguments ?? {}, MODES[mode]);
    for (const line of invocationLog(audit)) console.error(`[audit-cli] ${line}`);
    console.log(JSON.stringify(report(audit, mode)));
} finally {
    await closeHost(host);
}
