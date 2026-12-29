import { analyticRead, type AnalyticDialect, type Column, type RemoteSqlResult } from '@getdory/app-protocol';
import { tableContinuationSchema, tableMetadata, tableResultPage, type DriverOperations } from '@getdory/app-protocol/driver';
import { z } from 'zod';
import { checked, invalid, safe, subset } from './shared.ts';

export type Query = (sql: string, limit: number, signal: AbortSignal, database: string) => Promise<RemoteSqlResult>;
const target = z.strictObject({ table: z.string(), database: z.string().optional() });
const aggregate = target.extend({
    column: z.string().optional(),
    groupBy: z.string().optional(),
    operation: z.enum(['COUNT', 'SUM', 'MIN', 'MAX', 'AVG']),
    doryPage: tableContinuationSchema.optional(),
});

function records(columns: Column[], rows: unknown[][]) {
    return rows.map(row => Object.fromEntries(columns.map((field, i) => [field.name, row[i]])));
}

export async function sqlDriver(dialect: AnalyticDialect, defaultDatabase: string, run: Query, signal: AbortSignal): Promise<DriverOperations> {
    const mysql = dialect === 'mysql';
    const distributed = dialect === 'trino' || dialect === 'presto';
    const sqlite = dialect === 'sqlite';
    const quote = mysql ? String.fromCharCode(96) : '"';
    const ident = (value: string) => quote + checked(value).replaceAll(quote, quote + quote) + quote;
    const literal = (value: string) => "'" + checked(value).replaceAll("'", "''") + "'";
    function database(value = defaultDatabase) {
        if (sqlite && value !== 'main') invalid();
        return checked(value);
    }
    const execute = (sql: string, limit: number, s: AbortSignal, db?: string) => safe(s, () => run(sql, limit, s, database(db)));
    const list = async (sql: string, s: AbortSignal, db?: string) => {
        const result = await execute(sql, 10000, s, db);
        if (result.truncated) throw Error('DRIVER_ERROR');
        return result.rows;
    };
    // Catalog and schema are distinct. Escape embedded dots in the displayed name.
    const display = (value: string) => (value.includes('.') || value.includes('"') ? ident(value) : checked(value));
    function ref(db: string | undefined, table: string) {
        const base = database(db);
        if (distributed) {
            const pair = /^("(?:[^"]|"")+"|[^".]+)\.("(?:[^"]|"")+"|[^".]+)$/.exec(checked(table));
            if (!pair) invalid();
            const part = (text: string) => (text.startsWith('"') ? text.slice(1, -1).replaceAll('""', '"') : text);
            return { schema: part(pair[1]), name: part(pair[2]), path: [base, part(pair[1]), part(pair[2])].map(ident).join('.') };
        }
        return { schema: base, name: table, path: ident(base) + '.' + ident(table) };
    }
    function info(db: string | undefined) {
        return (distributed ? ident(database(db)) + '.' : '') + 'information_schema.';
    }
    const describe = async ({ database: db, table }: z.infer<typeof target>, s: AbortSignal) => {
        const { schema, name } = ref(db, table);
        const rows = await list(
            sqlite
                ? 'SELECT name, type, "notnull" FROM pragma_table_xinfo(' + literal(name) + ') WHERE hidden <> 1 ORDER BY cid'
                : 'SELECT column_name, data_type, is_nullable FROM ' +
                      info(db) +
                      'columns WHERE table_schema = ' +
                      literal(schema) +
                      ' AND table_name = ' +
                      literal(name) +
                      ' ORDER BY ordinal_position',
            s,
            db,
        );
        if (!rows.length) invalid();
        return rows.map(([field, type, nullable]) => ({
            name: checked(field),
            type: String(type || 'ANY'),
            nullable: sqlite ? Number(nullable) === 0 : nullable === 'YES',
        }));
    };
    const probe = await execute('SELECT 1', 1, signal);
    if (!probe.rows.length || !probe.columns.length) throw Error('DRIVER_ERROR');
    return {
        async listDatabases(_, s) {
            if (sqlite) return [{ database: 'main' }];
            const sql = distributed
                ? 'SHOW CATALOGS'
                : mysql
                  ? 'SHOW DATABASES'
                  : 'SELECT schema_name FROM information_schema.schemata ORDER BY schema_name';
            return (await list(sql, s)).map(row => ({ database: checked(row[0]) }));
        },
        async listTables({ database: db }, s) {
            if (sqlite)
                return (
                    await list("SELECT name FROM sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name", s, db)
                ).map(row => checked(row[0]));
            const sql =
                'SELECT table_schema, table_name FROM ' +
                info(db) +
                'tables WHERE ' +
                (distributed ? "table_schema <> 'information_schema'" : 'table_schema = ' + literal(database(db))) +
                ' ORDER BY table_schema, table_name';
            return (await list(sql, s, db)).map(([schema, table]) =>
                distributed ? display(checked(schema)) + '.' + display(checked(table)) : checked(table),
            );
        },
        describeTable: describe,
        async scan({ table, database: db, columns, offset, limit }, s) {
            const fields = await describe({ table, database: db }, s);
            const selected = subset(
                fields.map(c => c.name),
                columns,
            );
            const projection = selected.map(ident).join(', ');
            const source = ref(db, table).path;
            let sql = 'SELECT ' + projection + ' FROM ' + source;
            if (dialect === 'presto') {
                // Presto can disable OFFSET at the coordinator, even for OFFSET 0.
                if (offset > 0) {
                    const names = new Set(selected.map(name => name.toLowerCase()));
                    let marker = 'dory_position';
                    while (names.has(marker)) marker += '_';
                    sql = `SELECT ${projection} FROM (SELECT ${projection}, row_number() OVER () AS ${marker} FROM ${source}) AS dory_page WHERE ${marker} > ${offset}`;
                }
                sql += ' LIMIT ' + (limit + 1);
            } else {
                sql += distributed ? ' OFFSET ' + offset + ' ROWS LIMIT ' + (limit + 1) : ' LIMIT ' + (limit + 1) + ' OFFSET ' + offset;
            }
            const result = await execute(sql, limit + 1, s, db);
            const rows = records(result.columns, result.rows.slice(0, limit));
            return { rows, nextOffset: offset + rows.length, hasMore: result.truncated || result.rows.length > limit };
        },
        async executeSql({ sql, limit, database: db, readOnly }, s) {
            if (!readOnly || !analyticRead(sql, dialect)) throw Error('SQL_READ_ONLY');
            return execute(sql, limit, s, db);
        },
        async invoke({ method, args }, s) {
            if (method === 'describeMetadata') {
                const input = target.safeParse(args);
                if (!input.success) invalid();
                return tableMetadata({ columns: await describe(input.data, s), coverage: 'complete', origin: 'declared' });
            }
            const parsed = aggregate.safeParse(args);
            if (method !== 'sqlRead_aggregate' || !parsed.success) invalid();
            const { database: db, table, column, groupBy, operation, doryPage } = parsed.data;
            const fields = await describe({ table, database: db }, s);
            const field = (key: string) => (fields.some(c => c.name === key) ? ident(key) : invalid());
            const arg = column !== undefined ? field(column) : operation === 'COUNT' ? '*' : invalid();
            const group = groupBy !== undefined ? field(groupBy) : undefined;
            const sql =
                'SELECT ' +
                (group ? group + ' AS ' + ident('bucket') + ', ' : '') +
                operation +
                '(' +
                arg +
                ') AS ' +
                ident('value') +
                ' FROM ' +
                ref(db, table).path +
                (group ? ' GROUP BY ' + group + ' ORDER BY ' + group : '') +
                ' LIMIT 5001';
            const result = await execute(sql, 5000, s, db);
            return tableResultPage({
                columns: result.columns,
                rows: records(result.columns, result.rows),
                identity: { sql, db },
                doryPage,
                partial: result.truncated,
                replayable: true,
            });
        },
        close() {},
    };
}
