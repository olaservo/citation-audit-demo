// The host: an MCP client of both servers and the invoker in SEP-2624 terms.
// Calls a tool on the portal server and audits the result's citations on
// the response phase. Used by the terminal demo, the gateway, and audit-cli,
// which the Claude Code mod and the fast-agent plugin run.
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

import { citationIndex, listCitations, messagePrefix, type QuoteOutcome, type Stripped } from './citation-checks.ts';
import {
    discover,
    messagesOf,
    mutationError,
    newContext,
    runMutators,
    runValidators,
    validationError,
    type MutationOutcome,
    type MutationSummary,
    type Selected,
    type ValidationOutcome,
    type ValidationSummary
} from './invoker.ts';
import { CITATIONS_EXTENSION, type CitedToolResult } from '../citations/types.ts';
import type { AuditMode } from './modes.ts';
import { INTERCEPTORS_EXTENSION, type Interceptor, type InterceptorOverrides, type Severity } from './types.ts';

const CONFIG: Record<string, Record<string, unknown>> = {
    // Warn the reader when an answer names no source at all.
    'citation-binding': { uncitedSeverity: 'warn' },
    'citation-url-policy': { allowedSchemes: ['https'] },
    'citation-filter': { allowedSchemes: ['https'] }
};

/** The Interceptor Server and the interceptors it lists. */
export interface Auditor {
    interceptorServer: Client;
    interceptors: Interceptor[];
}

export interface Host extends Auditor {
    portal: Client;
}

export async function connect(script: string, capabilities: Record<string, unknown> = {}, env?: Record<string, string>): Promise<Client> {
    const client = new Client({ name: 'citation-audit-host', version: '0.1.0' }, { capabilities, versionNegotiation: { mode: 'auto' } });
    await client.connect(
        new StdioClientTransport({
            command: process.execPath,
            // Resolved here so the servers start from any working directory.
            args: ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL(script, import.meta.url))],
            ...(env && { env: { ...(process.env as Record<string, string>), ...env } }),
            stderr: 'ignore'
        })
    );
    return client;
}

/** `citations`: the citations capability to declare. The default says this client renders citations. */
export async function startHost(citations: Record<string, unknown> = { render: {} }): Promise<Host> {
    const portal = await connect('../citations/portal-server.ts', { extensions: { [CITATIONS_EXTENSION]: citations } });
    return { portal, ...(await startAuditor()) };
}

/** The Interceptor Server alone, for a host that calls the tool itself. */
export async function startAuditor(): Promise<Auditor> {
    const interceptorServer = await connect('./interceptor-server.ts');
    if (!interceptorServer.getServerCapabilities()?.extensions?.[INTERCEPTORS_EXTENSION]) {
        throw new Error(`the Interceptor Server does not declare ${INTERCEPTORS_EXTENSION}`);
    }
    return { interceptorServer, interceptors: await discover(interceptorServer, 'tools/call') };
}

export async function closeHost(host: Host): Promise<void> {
    await host.portal.close();
    await host.interceptorServer.close();
}

export interface Audit {
    /** The result as the portal server returned it. */
    result: CitedToolResult;
    validation: ValidationSummary;
    /** Absent when validation blocked. */
    mutation?: MutationSummary;
    /** The JSON-RPC error the host returns in place of a blocked result. */
    error?: { code: number; message: string; data: unknown };
    /** The result after applied mutations. Absent when blocked. */
    delivered?: CitedToolResult;
}

export async function callAndAudit(
    host: Host,
    name: string,
    args: Record<string, unknown>,
    overrides: Record<string, InterceptorOverrides> = {}
): Promise<Audit> {
    return auditResult(host, (await host.portal.callTool({ name, arguments: args })) as CitedToolResult, overrides);
}

/** Receiving order from SEP-2624: validate, then mutate only if validation did not block. */
export async function auditResult(
    auditor: Auditor,
    result: CitedToolResult,
    overrides: Record<string, InterceptorOverrides> = {}
): Promise<Audit> {
    const selected: Selected[] = auditor.interceptors.map(interceptor => ({
        interceptor,
        server: auditor.interceptorServer,
        overrides: overrides[interceptor.name],
        config: CONFIG[interceptor.name]
    }));

    const context = newContext();
    const validation = await runValidators(selected, 'tools/call', 'response', result, context);
    if (validation.blocked) return { result, validation, error: validationError(validation) };

    const mutation = await runMutators(selected, 'tools/call', 'response', result, context);
    if (mutation.failedInterceptor) return { result, validation, mutation, error: mutationError(mutation) };

    return { result, validation, mutation, delivered: mutation.payload as CitedToolResult };
}

/**
 * One line per interceptor invocation, as SEP-2624 asks implementations to log:
 * the resolved `mode` and `failOpen` with where each came from, and the
 * outcome. The first line is the payload. The demo's data holds no personal
 * details, so nothing is redacted.
 */
export function invocationLog(audit: Audit): string[] {
    const policy = (outcome: ValidationOutcome | MutationOutcome) =>
        `mode=${outcome.mode} (${outcome.modeSource}) failOpen=${outcome.failOpen} (${outcome.failOpenSource})`;
    const validations = audit.validation.outcomes.map(outcome => {
        const verdict = outcome.failure
            ? `failed: ${outcome.failure}`
            : `${outcome.result!.valid ? 'valid' : 'invalid'}${outcome.result!.severity ? ` ${outcome.result!.severity}` : ''}`;
        return `validation ${outcome.interceptor} ${policy(outcome)}: ${verdict}${outcome.blocks ? ', blocks' : ''}`;
    });
    const mutations = (audit.mutation?.outcomes ?? []).map(outcome => {
        const verdict = outcome.failure
            ? `failed: ${outcome.failure}`
            : !outcome.result!.modified
              ? 'unchanged'
              : outcome.applied
                ? 'modified, applied'
                : 'modified, shadow';
        return `mutation ${outcome.interceptor} ${policy(outcome)} priority=${outcome.priority}: ${verdict}`;
    });
    return [`payload ${JSON.stringify(audit.result)}`, ...validations, ...mutations];
}

export interface Finding {
    interceptor: string;
    severity: Severity;
    path?: string;
    message: string;
}

export interface CitationRow {
    /** The citation's `id`, else its `name`, else its index. */
    key: string;
    name?: string;
    url?: string;
    /** `flagged`: a check reported an error and the citation was not removed. */
    status: 'passed' | 'stripped' | 'flagged';
    /** The word a row starts with: the status, or for a passed citation with a quote, what the quote check found. */
    label: 'passed' | 'verified' | 'unverified' | 'stripped' | 'flagged';
    quote?: QuoteOutcome;
    /** A short name for the citation's `license`, such as "CC BY 4.0". */
    license?: string;
    /** The publisher or author to credit. */
    credit?: string;
    reasons: string[];
    /** The first reason without the URL or quote it ends in, after a count when there are several. */
    reason?: string;
}

/** How a part of the summary is drawn. */
export type Tone = 'ok' | 'error' | 'warning';

export interface AuditReport {
    mode: AuditMode;
    outcome: 'delivered' | 'blocked';
    /** The counts, such as "2 passed (1 unverified)" and "3 stripped", or "blocked (-32602)". */
    summary: Array<{ tone: Tone; text: string }>;
    /** The result to deliver. Absent when blocked. */
    delivered?: CitedToolResult;
    /** `reasons`: the errors of the validators that blocked. */
    error?: { code: number; message: string; reasons: string[] };
    citations: CitationRow[];
    findings: Finding[];
}

/** "CC BY-SA 4.0" for a Creative Commons URL, else the value as written. */
function licenseLabel(license: string): string {
    const cc = /creativecommons\.org\/licenses\/([a-z-]+)\/(\d+\.\d+)/i.exec(license);
    return cc ? `CC ${cc[1]!.toUpperCase()} ${cc[2]}` : license;
}

function shortReason(reasons: string[]): string | undefined {
    if (reasons.length === 0) return undefined;
    const first = reasons[0]!
        .replace(/: (https?:|file:|")[\s\S]*$/, '')
        .replace(/ in https?:\S+$/, ' in the source')
        .replaceAll('`', '');
    return reasons.length > 1 ? `${reasons.length} checks failed: ${first}` : first;
}

function summaryOf(audit: Audit, citations: CitationRow[]): AuditReport['summary'] {
    if (audit.error) return [{ tone: 'error', text: `blocked (${audit.error.code})` }];
    if (citations.length === 0) return [{ tone: 'warning', text: 'no citations' }];
    const count = (status: CitationRow['status']) => citations.filter(row => row.status === status).length;
    const unverified = citations.filter(row => row.label === 'unverified').length;
    return [
        { tone: 'ok' as const, text: `${count('passed')} passed${unverified ? ` (${unverified} unverified)` : ''}` },
        ...(count('stripped') ? [{ tone: 'error' as const, text: `${count('stripped')} stripped` }] : []),
        ...(count('flagged') ? [{ tone: 'warning' as const, text: `${count('flagged')} flagged` }] : [])
    ];
}

/** A flat report of one audit, for a client that renders the citations. */
export function report(audit: Audit, mode: AuditMode): AuditReport {
    const findings: Finding[] = audit.validation.outcomes.flatMap(messagesOf);
    const applied = audit.mutation?.outcomes.filter(outcome => outcome.applied) ?? [];
    const stripped = new Set(applied.flatMap(outcome => ((outcome.result?.info?.stripped ?? []) as Stripped[]).map(entry => entry.index)));
    // Absent when the quote check did not run or failed.
    const quotes = audit.validation.outcomes.find(outcome => outcome.interceptor === 'citation-quote-check')?.result?.info?.quotes as
        | Record<string, QuoteOutcome>
        | undefined;

    const citations = listCitations(audit.result).map(({ index, key, name, url, quotes: hasQuote, license, credit }): CitationRow => {
        const reasons = findings
            .filter(finding => citationIndex(finding.path) === index && finding.severity === 'error')
            // The row names the citation already.
            .map(finding => finding.message.replace(messagePrefix(audit.result, index), ''));
        // A quote the check did not look at is unverified.
        const quote = quotes?.[index] ?? (hasQuote ? 'unverified' : undefined);
        const status = stripped.has(index) ? 'stripped' : reasons.length > 0 ? 'flagged' : 'passed';
        const reason = shortReason(reasons);
        return {
            key,
            ...(name && { name }),
            ...(url && { url }),
            status,
            label: status === 'passed' && (quote === 'verified' || quote === 'unverified') ? quote : status,
            ...(quote && { quote }),
            ...(license && { license: licenseLabel(license) }),
            ...(credit && { credit }),
            reasons,
            ...(reason && { reason })
        };
    });

    const blocking = (audit.error?.data as { validationErrors?: Finding[] } | undefined)?.validationErrors ?? [];

    return {
        mode,
        outcome: audit.delivered ? 'delivered' : 'blocked',
        summary: summaryOf(audit, citations),
        ...(audit.delivered && { delivered: audit.delivered }),
        ...(audit.error && {
            error: { code: audit.error.code, message: audit.error.message, reasons: blocking.map(entry => `${entry.interceptor}: ${entry.message}`) }
        }),
        citations,
        findings
    };
}
