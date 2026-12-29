import type { DriverNetwork } from '@getdory/app-protocol';
import { invalid } from './shared.ts';

export function endpoint(input: string) {
    const url = URL.parse(input);
    if (!url || !['https:', 'http:'].includes(url.protocol) || url.search || url.hash || url.username || url.password || url.pathname !== '/')
        invalid();
    return url;
}

export async function request(network: DriverNetwork, url: URL, init: RequestInit) {
    const response = await network.fetch(url.href, { ...init, redirect: 'error' });
    if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw Error('DRIVER_ERROR');
    }
    const reader = response.body.getReader();
    const data: Uint8Array[] = [];
    let size = 0;
    try {
        for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
            if (size > 8 * 1024 * 1024) throw Error('RESULT_ROW_TOO_LARGE');
            data.push(chunk.value);
        }
    } finally {
        await reader.cancel();
    }
    const json: unknown = JSON.parse(Buffer.concat(data).toString('utf8'), (_key: string, value: unknown, context?: { source: string }) =>
        typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value) ? (context?.source ?? String(value)) : value,
    );
    return json;
}
