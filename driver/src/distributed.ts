import type { DriverNetwork, RemoteConfig, Column } from '@getdory/app-protocol';
import { z } from 'zod';
import manifest from '../../dory.manifest.json' with { type: 'json' };
import { endpoint, request } from './http.ts';
import { checked, invalid } from './shared.ts';
import { sqlDriver } from './sql.ts';

const page = z.object({
    nextUri: z.string().optional(),
    columns: z.array(z.object({ name: z.string(), type: z.string() })).optional(),
    data: z.array(z.array(z.json())).optional(),
    error: z.never().optional(),
});
export async function connect({ remote }: RemoteConfig, signal: AbortSignal, network?: DriverNetwork) {
    if (!network) invalid();
    const server = endpoint(remote.endpoint);
    const dialect = manifest.driver.id === 'trino' ? 'trino' : 'presto';
    const prefix = dialect === 'trino' ? 'X-Trino-' : 'X-Presto-';
    const username = checked(remote.username);
    if (remote.password && server.protocol !== 'https:') invalid();
    return sqlDriver(
        dialect,
        checked(remote.catalog),
        async (sql, limit, s, catalog) => {
            const headers: Record<string, string> = {
                [prefix + 'User']: username,
                [prefix + 'Catalog']: catalog,
                [prefix + 'Schema']: checked(remote.schema),
                [prefix + 'Source']: 'Dory',
            };
            if (remote.password) headers.authorization = 'Basic ' + Buffer.from(username + ':' + remote.password).toString('base64');
            let next: URL | undefined;
            let columns: Column[] = [];
            const rows: unknown[][] = [];
            let totalBytes = 0;
            try {
                for (let index = 0; index < 2048; index++) {
                    const target: URL = next ?? new URL('/v1/statement', server);
                    const data = page.parse(
                        await request(network, target, { headers, signal: s, ...(next ? { method: 'GET' } : { method: 'POST', body: sql }) }),
                    );
                    next = undefined;
                    if (data.nextUri) {
                        const link = new URL(data.nextUri, server);
                        if (link.origin !== server.origin || link.username || link.password || !link.pathname.startsWith('/v1/statement/')) invalid();
                        next = link;
                    }
                    if (data.columns) columns = data.columns;
                    for (const row of data.data ?? []) {
                        if (rows.length === limit) return { columns, rows, truncated: true };
                        totalBytes += Buffer.byteLength(JSON.stringify(row));
                        if (totalBytes > 3 * 1024 * 1024) throw Error('RESULT_ROW_TOO_LARGE');
                        rows.push(row);
                    }
                    if (!next) {
                        if (!columns.length) throw Error('DRIVER_ERROR');
                        return { columns, rows, truncated: false };
                    }
                }
                throw Error('DRIVER_ERROR');
            } finally {
                if (next)
                    await network
                        .fetch(next.href, { method: 'DELETE', headers, signal: AbortSignal.timeout(2000), redirect: 'error' })
                        .then(response => response.body?.cancel())
                        .catch(() => {});
            }
        },
        signal,
    );
}
