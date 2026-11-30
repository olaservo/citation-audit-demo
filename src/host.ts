// The host: an MCP client of both servers and the invoker in SEP-2624 terms.
// Calls a tool on the portal server and audits the result's citations on
// the response phase. Used by the terminal demo, the Claude Code mod, and
// the gateway.
import { fileURLToPath } from 'node:url';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

import { citationIndex, listCitations, type QuoteOutcome, type Stripped } from './citation-checks.ts';
import { NAMESPACE_INTERCEPTOR, namespaceLabel, SEPARATOR } from './citation-namespace.ts';
import { PrefixAllocator } from './citation-prefixes.ts';
import {
    discover,
    messagesOf,
    mutationError,
    newContext,
    runMutators,
    runValidators,
    validationError,
    type MutationSummary,
    type Selected,
    type ValidationSummary
} from './invoker.ts';
import {
    CITATIONS_EXTENSION,
    INTERCEPTORS_EXTENSION,
    type CitedToolResult,
    type Interceptor,
    type InterceptorOverrides,
    type Severity
} from './types.ts';

export type AuditMode = 'audit' | 'strip' | 'block';

/**
 * Invoker overrides for each mode. `audit` keeps the server-declared defaults.
 * `citation-namespace` is declared active, so it runs in every mode.
 */
export const MODES: Record<AuditMode, Record<string, InterceptorOverrides>> = {
    audit: {},
    strip: { 'citation-filter': { mode: 'active', timeoutMs: 2000 } },
    block: {
        'citation-url-policy': { mode: 'active' },
        'citation-quote-check': { mode: 'active', timeoutMs: 2000 },
        'citation-license': { mode: 'active' },
        'citation-filter': { mode: 'active', timeoutMs: 2000 }
    }
};

const CONFIG: Record<string, Record<string, unknown>> = {
    // Warn the reader when an answer names no source at all.
    'citation-binding': { uncitedSeverity: 'warn' },
    'citation-url-policy': { allowedSchemes: ['https'] },
    'citation-filter': { allowedSchemes: ['https'] }
};

export interface Host {
    portal: Client;
    interceptorServer: Client;
    interceptors: Interceptor[];
    /** Gives each tool call on this host its citation prefix, unless the caller passes its own allocator. */
    prefixes: PrefixAllocator;
}

export interface HostOptions {
    /** A fresh allocator with a random key unless the demo, a test, or the CLI passes one. */
    prefixes?: PrefixAllocator;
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
export async function startHost(citations: Record<string, unknown> = { render: {} }, options: HostOptions = {}): Promise<Host> {
    const portal = await connect('./portal-server.ts', { extensions: { [CITATIONS_EXTENSION]: citations } });
    const interceptorServer = await connect('./interceptor-server.ts');
    if (!interceptorServer.getServerCapabilities()?.extensions?.[INTERCEPTORS_EXTENSION]) {
        throw new Error(`the Interceptor Server does not declare ${INTERCEPTORS_EXTENSION}`);
    }
    const interceptors = await discover(interceptorServer, 'tools/call');
    // The report keys rows by prefix, so a result delivered without one would be mislabelled.
    if (!interceptors.some(interceptor => interceptor.name === NAMESPACE_INTERCEPTOR)) {
        throw new Error(`the Interceptor Server does not offer ${NAMESPACE_INTERCEPTOR}`);
    }
    return {
        portal,
        interceptorServer,
        interceptors,
        prefixes: options.prefixes ?? new PrefixAllocator()
    };
}

export async function closeHost(host: Host): Promise<void> {
    await host.portal.close();
    await host.interceptorServer.close();
}

export interface Audit {
    /** The citation prefix the host gave this tool call. Absent in audits built without a host. */
    prefix?: string;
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

/**
 * Receiving order from SEP-2624: validate, then mutate only if validation did
 * not block. `prefixes`: the scope the call's citation prefix comes from, such
 * as a gateway's client connection. The host's own by default.
 */
export async function callAndAudit(
    host: Host,
    name: string,
    args: Record<string, unknown>,
    overrides: Record<string, InterceptorOverrides> = {},
    prefixes: PrefixAllocator = host.prefixes
): Promise<Audit> {
    // Taken here, on the invoker's side of the trust boundary, so the audited
    // server can neither predict nor choose the labels its result ends up with.
    const prefix = prefixes.take();
    const selected: Selected[] = host.interceptors.map(interceptor => ({
        interceptor,
        server: host.interceptorServer,
        overrides: overrides[interceptor.name],
        config: interceptor.name === NAMESPACE_INTERCEPTOR ? { prefix } : CONFIG[interceptor.name]
    }));

    const result = (await host.portal.callTool({ name, arguments: args })) as CitedToolResult;
    const context = newContext();
    const validation = await runValidators(selected, 'tools/call', 'response', result, context);
    if (validation.blocked) return { prefix, result, validation, error: validationError(validation) };

    const mutation = await runMutators(selected, 'tools/call', 'response', result, context);
    if (mutation.failedInterceptor) return { prefix, result, validation, mutation, error: mutationError(mutation) };

    return { prefix, result, validation, mutation, delivered: mutation.payload as CitedToolResult };
}

export interface Finding {
    interceptor: string;
    severity: Severity;
    path?: string;
    message: string;
}

export interface CitationRow {
    /**
     * `originalKey` under the call's prefix, unique across the session. For a
     * citation with an `id` it is the label in the delivered text, `k3f9-c1`.
     */
    key: string;
    /** The citation's `id` as the server sent it, else its `name`, else its index. Findings use these. */
    originalKey: string;
    name?: string;
    url?: string;
    /** `flagged`: a check reported an error and the citation was not removed. */
    status: 'passed' | 'stripped' | 'flagged';
    quote?: QuoteOutcome;
    /** A short name for the citation's `license`, such as "CC BY 4.0". */
    license?: string;
    /** The citation's `license` as the server wrote it, when that is a URL. */
    licenseUrl?: string;
    /** The publisher or author to credit. */
    credit?: string;
    reasons: string[];
    /** The quoted `text`. */
    text?: string;
    description?: string;
    /** The JSON Pointer the citation is bound by. */
    pointer?: string;
    datePublished?: string;
    /** `mcp:annotations.lastModified`: when the cited data last changed. */
    lastModified?: string;
    thumbnailUrl?: string;
}

export interface AuditReport {
    mode: AuditMode;
    /** The citation prefix of this tool call. */
    prefix?: string;
    outcome: 'delivered' | 'blocked';
    /** The content blocks to deliver. Absent when blocked. */
    content?: CitedToolResult['content'];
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

/** A flat report of one audit, for a client that renders the citations. */
export function report(audit: Audit, mode: AuditMode): AuditReport {
    const findings: Finding[] = audit.validation.outcomes.flatMap(messagesOf);
    const applied = audit.mutation?.outcomes.filter(outcome => outcome.applied) ?? [];
    const stripped = new Set(applied.flatMap(outcome => ((outcome.result?.info?.stripped ?? []) as Stripped[]).map(entry => entry.index)));
    // Absent when the quote check did not run or failed.
    const quotes = audit.validation.outcomes.find(outcome => outcome.interceptor === 'citation-quote-check')?.result?.info?.quotes as
        | Record<string, QuoteOutcome>
        | undefined;

    const { prefix } = audit;
    // Checks and findings see the server's ids; rows also get the call-scoped key.
    const scoped = (key: string, id: string | undefined) => {
        if (!prefix) return key;
        return id === undefined ? `${prefix}${SEPARATOR}${key}` : namespaceLabel(prefix, id);
    };

    const citations = listCitations(audit.result).map(({ index, key, id, name, url, quotes: hasQuote, license, credit, ...details }): CitationRow => {
        const reasons = findings
            .filter(finding => citationIndex(finding.path) === index && finding.severity === 'error')
            .map(finding => finding.message);
        // A quote the check did not look at is unverified.
        const quote = quotes?.[index] ?? (hasQuote ? 'unverified' : undefined);
        return {
            key: scoped(key, id),
            originalKey: key,
            ...(name && { name }),
            ...(url && { url }),
            status: stripped.has(index) ? 'stripped' : reasons.length > 0 ? 'flagged' : 'passed',
            ...(quote && { quote }),
            ...(license && { license: licenseLabel(license) }),
            ...(license && /^https?:\/\//i.test(license) && { licenseUrl: license }),
            ...(credit && { credit }),
            reasons,
            ...details
        };
    });

    const blocking = (audit.error?.data as { validationErrors?: Finding[] } | undefined)?.validationErrors ?? [];

    return {
        mode,
        ...(prefix && { prefix }),
        outcome: audit.delivered ? 'delivered' : 'blocked',
        ...(audit.delivered && { content: audit.delivered.content }),
        ...(audit.error && {
            error: { code: audit.error.code, message: audit.error.message, reasons: blocking.map(entry => `${entry.interceptor}: ${entry.message}`) }
        }),
        citations,
        findings
    };
}
