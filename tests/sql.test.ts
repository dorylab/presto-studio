import assert from 'node:assert/strict';
import test from 'node:test';
import { sqlDriver } from '../driver/src/sql.ts';

const signal = new AbortController().signal;
test('Explorer, Knowledge and structured reads use quoted, validated identifiers', async () => {
    const queries: string[] = [];
    const driver = await sqlDriver(
        'postgres',
        'public',
        async sql => {
            queries.push(sql);
            if (sql.includes('information_schema.columns'))
                return {
                    columns: [],
                    rows: [
                        ['month', 'text', 'YES'],
                        ['amount', 'decimal', 'NO'],
                    ],
                    truncated: false,
                };
            return {
                columns: [
                    { name: 'bucket', type: 'text' },
                    { name: 'value', type: 'decimal' },
                ],
                rows: [['Jan', '12000.00']],
                truncated: false,
            };
        },
        signal,
    );
    const args = { table: 'a.b"c', groupBy: 'month', operation: 'SUM', column: 'amount' };
    const run = (input: Record<string, unknown>) => Promise.resolve(driver.invoke!({ method: 'sqlRead_aggregate', args: input }, signal));
    const snapshot = await run(args);
    assert.deepEqual(snapshot, {
        kind: 'dory.table.v1',
        columns: [
            { name: 'bucket', type: 'text' },
            { name: 'value', type: 'decimal' },
        ],
        rows: [{ bucket: 'Jan', value: '12000.00' }],
        scope: 'complete',
        replayable: true,
    });
    assert.match(queries.at(-1)!, /FROM "public"\."a\.b""c" GROUP BY "month"/);
    await assert.rejects(run({ ...args, column: 'missing' }), /INVALID_REQUEST/);
    await assert.rejects(run({ ...args, sql: 'DROP TABLE x' }), /INVALID_REQUEST/);
    const meta = await driver.invoke!({ method: 'describeMetadata', args: { table: args.table } }, signal);
    assert.deepEqual(meta, {
        version: 1,
        coverage: 'complete',
        origin: 'declared',
        columns: [
            { name: 'month', type: 'text', nullable: true },
            { name: 'amount', type: 'decimal', nullable: false },
        ],
    });
});
test('read-only console enforces permissions and SQL boundaries before dispatch', async () => {
    const driver = await sqlDriver(
        'postgres',
        'public',
        async sql => {
            assert.equal(sql, 'SELECT 1');
            return { columns: [{ name: 'one', type: 'INTEGER' }], rows: [[1]], truncated: false };
        },
        signal,
    );
    for (const sql of ['DROP TABLE a', 'WITH a AS (DELETE FROM x) SELECT * FROM a', 'SELECT 1; SELECT 2']) {
        await assert.rejects(Promise.resolve(driver.executeSql!({ sql, readOnly: true, limit: 10 }, signal)), /SQL_READ_ONLY/);
    }
    await assert.rejects(Promise.resolve(driver.executeSql!({ sql: 'SELECT 1', readOnly: false, limit: 10 }, signal)), /SQL_READ_ONLY/);
});
test('the query boundary redacts upstream errors', async () => {
    await assert.rejects(
        sqlDriver(
            'mysql',
            'shop',
            async () => {
                throw Error('private connection details');
            },
            signal,
        ),
        { message: 'DRIVER_ERROR' },
    );
});

test('Presto scans page without coordinator OFFSET support and avoid marker collisions', async () => {
    const queries: string[] = [];
    const driver = await sqlDriver(
        'presto',
        'tpch',
        async sql => {
            queries.push(sql);
            if (sql.includes('information_schema.')) {
                return { columns: [], rows: [['DORY_POSITION', 'bigint', 'NO']], truncated: false };
            }
            return { columns: [{ name: 'DORY_POSITION', type: 'bigint' }], rows: [[1], [2]], truncated: false };
        },
        signal,
    );
    assert.ok(driver.scan);
    const first = await driver.scan({ table: 'tiny.orders', limit: 1, offset: 0 }, signal);
    assert.equal(queries.at(-1), 'SELECT "DORY_POSITION" FROM "tpch"."tiny"."orders" LIMIT 2');
    assert.equal(first.hasMore, true);
    await driver.scan({ table: 'tiny.orders', limit: 1, offset: 1 }, signal);
    assert.match(queries.at(-1)!, /row_number\(\) OVER \(\) AS dory_position_ .*WHERE dory_position_ > 1 LIMIT 2$/);
    assert.ok(!queries.some(query => query.includes('OFFSET')));
});
