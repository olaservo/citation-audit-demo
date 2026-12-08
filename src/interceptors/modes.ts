// The demo's three modes, as invoker overrides on the server-declared defaults.
import type { InterceptorOverrides } from './types.ts';

export type AuditMode = 'audit' | 'strip' | 'block';

/** Invoker overrides for each mode. `audit` keeps the server-declared defaults. */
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
