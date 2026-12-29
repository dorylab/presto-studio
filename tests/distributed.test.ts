import assert from 'node:assert/strict';
import test from 'node:test';
import { open } from '../driver/src/index.ts';
import manifest from '../dory.manifest.json' with { type: 'json' };
const config = { remote: { endpoint: 'https://query.example', catalog: 'warehouse', schema: 'public', username: 'reader' } };
const columns = [{ name: 'id', type: 'bigint' }];
test('coordinator pagination, engine headers and early cancellation', async () => {
    const methods: string[] = [];
    const session = await open(config, undefined, {
        fetch: async (url, init) => {
            const method = init?.method ?? 'GET';
            methods.push(method);
            const prefix = manifest.driver.id === 'presto' ? 'X-Presto-' : 'X-Trino-';
            assert.equal(new Headers(init?.headers).get(prefix + 'User'), 'reader');
            if (method === 'DELETE') return new Response(null, { status: 204 });
            if (init?.body === 'SELECT 1') return Response.json({ columns, data: [[1]] });
            if (method === 'POST') return Response.json({ nextUri: url + '/1' });
            return Response.json({ columns, data: [[1], [2]], nextUri: url + '/2' });
        },
    });
    const result = await session.executeSql({ sql: 'SELECT * FROM orders', limit: 1, readOnly: true });
    assert.deepEqual(result.rows, [[1]]);
    assert.equal(result.truncated, true);
    assert.deepEqual(methods, ['POST', 'POST', 'GET', 'DELETE']);
    await session.close();
});
test('pagination never forwards credentials to other origins', async () => {
    let requests = 0;
    await assert.rejects(
        open(config, undefined, {
            fetch: async () => {
                requests++;
                return Response.json({ nextUri: 'https://other.example/v1/statement/1' });
            },
        }),
        /INVALID_REQUEST/,
    );
    assert.equal(requests, 1);
});
