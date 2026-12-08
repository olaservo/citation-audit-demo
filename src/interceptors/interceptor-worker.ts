// Runs one hosted interceptor on a worker thread, so the Interceptor Server can
// stop it when its `timeoutMs` runs out. The worker loads the interceptors,
// says it is ready, and then runs one job.
import { parentPort } from 'node:worker_threads';

import type { CitedToolResult } from '../citations/types.ts';
import { INTERCEPTORS, type Config } from './hosted.ts';

const port = parentPort!;
port.once('message', async ({ name, payload, config }: { name: string; payload: CitedToolResult; config: Config }) => {
    const entry = INTERCEPTORS.find(candidate => candidate.descriptor.name === name)!;
    try {
        const output = entry.mutate ? await entry.mutate(payload, config) : await entry.check!(payload, config);
        port.postMessage({ output });
    } catch (error) {
        port.postMessage({ error: error instanceof Error ? error.message : String(error) });
    }
});
port.postMessage({ ready: true });
