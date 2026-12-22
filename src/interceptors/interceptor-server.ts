// Interceptor Server (SEP-2624): hosts four citation validators and one
// mutator, and nothing else. Serves `interceptors/list` and
// `interceptor/invoke` over stdio.
import { Worker } from 'node:worker_threads';

import { McpServer, ProtocolError } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';

import type { CitedToolResult } from '../citations/types.ts';
import { nameCitations } from './citation-checks.ts';
import { INTERCEPTORS, type Config, type Hosted } from './hosted.ts';
import {
    hookMatches,
    INTERCEPTORS_EXTENSION,
    InvokeParamsSchema,
    InvokeResultSchema,
    ListInterceptorsParamsSchema,
    ListInterceptorsResultSchema,
    type Hook,
    type Interceptor,
    type MutationResult,
    type Severity,
    type ValidationResult
} from './types.ts';

const HOOK_PHASES = ['request', 'response'] as const;

// SEP-2624: configuration and payloads MUST be validated before processing.
const PayloadSchema = z.looseObject({
    content: z.array(z.looseObject({ type: z.string() })).optional(),
    _meta: z.record(z.string(), z.unknown()).optional()
});

/** The descriptor as advertised, with a `configSchema` generated from `config`. */
function descriptorOf({ descriptor, config }: Hosted): Interceptor {
    // `io: 'input'` describes what an invoker sends, where a field with a default is optional.
    const { $schema: _draft, ...configSchema } = z.toJSONSchema(config, { io: 'input' });
    return { ...descriptor, configSchema: configSchema as Interceptor['configSchema'] };
}

const SEVERITY_RANK: Record<Severity, number> = { info: 0, warn: 1, error: 2 };

type Output<T> = { output: T } | { error: string };

const WORKER = new URL('./interceptor-worker.ts', import.meta.url);
// Enough for the four validators to run at once without waiting for a worker to load.
const SPARE_WORKERS = 4;
const spares: Promise<Worker>[] = [];

/** A worker that has loaded the interceptors and waits for one job. */
function startWorker(): Promise<Worker> {
    // Node strips the types itself, which starts faster than the tsx loader.
    const worker = new Worker(WORKER, { execArgv: [] });
    // Idle workers do not keep the server running once its client has gone.
    worker.unref();
    const ready = new Promise<Worker>((resolve, reject) => {
        worker.once('message', () => resolve(worker));
        worker.once('error', reject);
    });
    // A spare that fails to load fails the invocation that takes it.
    ready.catch(() => {});
    return ready;
}

function takeWorker(): Promise<Worker> {
    while (spares.length < SPARE_WORKERS) spares.push(startWorker());
    const worker = spares.shift()!;
    spares.push(startWorker());
    return worker;
}

/**
 * Runs the interceptor on a loaded worker thread and terminates the worker if
 * it runs past `timeoutMs`, so a synchronous check is cancelled too.
 */
async function runInWorker<T>(name: string, payload: CitedToolResult, config: Config, timeoutMs: number, expired: () => Error): Promise<T> {
    const worker = await takeWorker();
    return new Promise((resolve, reject) => {
        const settle = (finish: () => void) => {
            clearTimeout(timer);
            void worker.terminate();
            finish();
        };
        worker.on('message', (message: Output<T>) =>
            settle(() => ('error' in message ? reject(new Error(message.error)) : resolve(message.output)))
        );
        worker.once('error', error => settle(() => reject(error)));
        worker.once('exit', code => settle(() => reject(new Error(`interceptor worker exited with code ${code}`))));
        const timer = setTimeout(() => settle(() => reject(expired())), timeoutMs);
        worker.postMessage({ name, payload, config });
    });
}

/**
 * Runs one interceptor and turns what it throws into the SEP's errors. With
 * `timeoutMs` it runs on a worker thread and is cancelled when the time runs
 * out. Without it, it runs here.
 */
async function runHosted<T>(
    { name, phase, timeoutMs }: z.infer<typeof InvokeParamsSchema>,
    payload: CitedToolResult,
    config: Config,
    run: () => T | Promise<T>
): Promise<T> {
    try {
        if (timeoutMs === undefined) return await run();
        const expired = () => new ProtocolError(-32000, 'Interceptor execution timeout', { interceptor: name, timeoutMs, phase });
        return await runInWorker<T>(name, payload, config, timeoutMs, expired);
    } catch (error) {
        if (error instanceof ProtocolError) throw error;
        const reason = error instanceof Error ? error.message : String(error);
        throw new ProtocolError(-32603, 'Interceptor execution failed', { interceptor: name, reason });
    }
}

function buildServer(): McpServer {
    const mcp = new McpServer({ name: 'citation-interceptors', version: '0.1.0' });
    mcp.server.registerCapabilities({ extensions: { [INTERCEPTORS_EXTENSION]: { supportedEvents: ['tools/call'] } } });

    mcp.server.setRequestHandler(
        'interceptors/list',
        { params: ListInterceptorsParamsSchema, result: ListInterceptorsResultSchema },
        params => ({
            interceptors: INTERCEPTORS.map(descriptorOf).filter(
                descriptor => !params?.event || HOOK_PHASES.some(phase => hookMatches(descriptor.hooks, params.event!, phase))
            )
        })
    );

    mcp.server.setRequestHandler(
        'interceptor/invoke',
        { params: InvokeParamsSchema, result: InvokeResultSchema },
        async (params): Promise<ValidationResult | MutationResult> => {
            const entry = INTERCEPTORS.find(candidate => candidate.descriptor.name === params.name);
            if (!entry) {
                throw new ProtocolError(-32602, `Unknown interceptor: ${params.name}`, { interceptor: params.name });
            }
            if (!hookMatches(entry.descriptor.hooks, params.event, params.phase)) {
                throw new ProtocolError(-32602, `${params.name} does not hook ${params.event} (${params.phase})`, {
                    interceptor: params.name
                });
            }

            // The error shape of the SEP's "Configuration invalid" example.
            const invalid = (what: string, error: z.ZodError) =>
                new ProtocolError(-32603, 'Interceptor execution failed', {
                    interceptor: params.name,
                    reason: `Invalid ${what}: ${z.prettifyError(error)}`
                });
            const parsedConfig = entry.config.safeParse(params.config ?? {});
            if (!parsedConfig.success) throw invalid('config', parsedConfig.error);
            const parsedPayload = PayloadSchema.safeParse(params.payload);
            if (!parsedPayload.success) throw invalid('payload', parsedPayload.error);

            const started = performance.now();
            const payload = parsedPayload.data as CitedToolResult;
            const config = parsedConfig.data;
            const common = { interceptor: params.name, phase: params.phase };

            if (entry.mutate) {
                const mutation = await runHosted(params, payload, config, () => entry.mutate!(payload, config));
                return { ...common, type: 'mutation', durationMs: Math.round(performance.now() - started), ...mutation };
            }

            const { messages: found, info } = await runHosted(params, payload, config, () => entry.check!(payload, config));
            const messages = nameCitations(payload, found);
            const worst = messages.reduce<Severity | undefined>(
                (top, message) => (top === undefined || SEVERITY_RANK[message.severity] > SEVERITY_RANK[top] ? message.severity : top),
                undefined
            );
            return {
                ...common,
                type: 'validation',
                durationMs: Math.round(performance.now() - started),
                info,
                valid: worst !== 'error',
                ...(worst && { severity: worst }),
                messages
            };
        }
    );

    return mcp;
}

void serveStdio(buildServer);
console.error('[citation-interceptors] serving over stdio');
