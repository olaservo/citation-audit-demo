// The interceptors the Interceptor Server hosts. Kept apart from the server so
// a worker thread can load them without starting a second server.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { z } from 'zod';

import {
    BindingConfigSchema,
    checkBinding,
    checkLicense,
    checkQuotes,
    checkUrlPolicy,
    LicenseConfigSchema,
    QuoteCheckConfigSchema,
    stripBadCitations,
    UrlPolicyConfigSchema,
    type CheckOutput,
    type SourceLookup
} from './citation-checks.ts';
import type { CitedToolResult } from '../citations/types.ts';
import { MODES, type AuditMode } from './modes.ts';
import type { Hook, Interceptor, MutationResult } from './types.ts';

const HOOKS: Hook[] = [{ events: ['tools/call'], phase: 'response' }];
// Snapshots of cited sources, keyed by URL in corpus/index.json. A deployed
// auditor would fetch sources under the SEP-3094 dereferencing rules.
const corpusDir = process.env.CITATION_CORPUS ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'corpus');

const lookupSource: SourceLookup = async url => {
    const index = JSON.parse(await readFile(join(corpusDir, 'index.json'), 'utf8')) as Record<string, string>;
    const file = index[url];
    return file ? readFile(join(corpusDir, file), 'utf8') : undefined;
};

export type Config = Record<string, unknown>;
type Check = (result: CitedToolResult, config: Config) => CheckOutput | Promise<CheckOutput>;
type Mutate = (result: CitedToolResult, config: Config) => Promise<Pick<MutationResult, 'modified' | 'payload' | 'info'>>;

/** An interceptor this server hosts. `config` validates the config an invoker sends. */
export interface Hosted {
    descriptor: Omit<Interceptor, 'configSchema'>;
    config: z.ZodType<Config>;
    check?: Check;
    mutate?: Mutate;
}

export const INTERCEPTORS: Hosted[] = [
    {
        descriptor: {
            name: 'citation-binding',
            version: '0.1.0',
            description: 'Checks that the citations in a tool result\'s `_meta` line up with markers in its text or with the values their pointers name',
            type: 'validation',
            hooks: HOOKS,
            mode: 'audit'
        },
        config: BindingConfigSchema,
        check: checkBinding
    },
    {
        descriptor: {
            name: 'citation-url-policy',
            version: '0.1.0',
            description: 'Rejects citation URLs outside the scheme allow-list or pointing at private, loopback, or link-local addresses',
            type: 'validation',
            hooks: HOOKS,
            mode: 'audit'
        },
        config: UrlPolicyConfigSchema,
        check: checkUrlPolicy
    },
    {
        descriptor: {
            name: 'citation-quote-check',
            version: '0.1.0',
            description: "Checks that each citation's quoted `text` appears in a snapshot of the cited source",
            type: 'validation',
            hooks: HOOKS,
            mode: 'audit',
            // The corpus lookup can fail. An unreadable corpus should not block tool results.
            failOpen: true
        },
        config: QuoteCheckConfigSchema,
        check: (result, config) => checkQuotes(result, lookupSource, config)
    },
    {
        descriptor: {
            name: 'citation-license',
            version: '0.1.0',
            description: 'Checks that each citation carries a `license`, and names a publisher or author when the license requires attribution',
            type: 'validation',
            hooks: HOOKS,
            mode: 'audit'
        },
        config: LicenseConfigSchema,
        check: checkLicense
    },
    {
        descriptor: {
            name: 'citation-filter',
            version: '0.1.0',
            description:
                'Removes citations that fail the binding, URL policy, or quote checks at severity "error", with their markers and link definitions',
            type: 'mutation',
            hooks: HOOKS,
            mode: 'audit',
            // In the recommended range for security sanitization.
            priorityHint: -10000
        },
        // The filter runs the URL policy check, so it takes that check's config.
        config: UrlPolicyConfigSchema,
        mutate: async (result, config) => {
            const { result: payload, stripped } = await stripBadCitations(result, lookupSource, config);
            return { modified: stripped.length > 0, payload, info: { stripped } };
        }
    }
];

// An invoker that sends no overrides, such as goose, runs each interceptor in
// its declared mode. CITATION_AUDIT_MODE declares the modes that the invoker
// mode of the same name sets as overrides.
const declared = process.env.CITATION_AUDIT_MODE as AuditMode | undefined;
if (declared !== undefined) {
    if (!(declared in MODES)) throw new Error(`unknown CITATION_AUDIT_MODE "${declared}": expected ${Object.keys(MODES).join(', ')}`);
    for (const { descriptor } of INTERCEPTORS) {
        descriptor.mode = MODES[declared][descriptor.name]?.mode ?? descriptor.mode;
    }
}
