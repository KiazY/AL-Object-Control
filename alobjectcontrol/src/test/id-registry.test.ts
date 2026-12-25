import * as assert from 'assert';
import { afterEach, beforeEach, describe, it } from 'mocha';
import { DevOpsClient } from '../devops/devops-client';
import { IdRegistry } from '../registry/id-registry';
import { fieldsFile, objectsFile, RegistryItem } from '../registry/registry-item';
import { FakeDevOps } from './fake-devops';

const TABLES = '/objects/table.json';
const ANA = 'ana@contoso.com';
const RUI = 'rui@contoso.com';

describe('IdRegistry', () => {
    const originalFetch = globalThis.fetch;
    let devOps: FakeDevOps;
    let ana: IdRegistry;
    let rui: IdRegistry;

    beforeEach(() => {
        devOps = new FakeDevOps();
        globalThis.fetch = devOps.fetch;
        ana = createRegistry();
        rui = createRegistry();
    });
    afterEach(() => { globalThis.fetch = originalFetch; });

    it('creates the file in an empty repository', async () => {
        assert.deepStrictEqual(await reserve(ana, 'Sales App', table(50100, 'Loyalty')), []);
        assert.deepStrictEqual(devOps.readJson(TABLES), { 50100: { name: 'Loyalty', app: 'Sales App', createdBy: ANA } });
    });

    it('keeps both IDs when two developers save at the same time', async () => {
        await reserve(ana, 'Sales App', table(50000, 'First'));
        // Ana saves after Rui has read the registry, but before his push.
        devOps.beforeNextPush = () => reserve(ana, 'Sales App', table(50100, 'Loyalty'));
        const conflicts = await reserve(rui, 'Finance App', table(50101, 'Credit'));

        assert.deepStrictEqual(conflicts, []);
        assert.strictEqual(devOps.refusedPushes, 1);
        assert.deepStrictEqual(Object.keys(devOps.readJson(TABLES)), ['50000', '50100', '50101']);
    });

    it('gives a disputed ID to the first developer and reports the conflict to the second', async () => {
        await reserve(ana, 'Sales App', table(50000, 'First'));
        devOps.beforeNextPush = () => reserve(ana, 'Sales App', table(50100, 'Loyalty'));
        const conflicts = await reserve(rui, 'Finance App', table(50100, 'Credit'));

        assert.deepStrictEqual(conflicts.map((conflict) => conflict.reservedBy), [{ name: 'Loyalty', app: 'Sales App', createdBy: ANA }]);
        assert.strictEqual(devOps.readJson(TABLES)[50100].name, 'Loyalty');
        assert.strictEqual(await rui.getNextId(TABLES, 50100, 50199), 50101);
    });

    it('handles many simultaneous saves in the same window without conflicts', async () => {
        const ids = Array.from({ length: 20 }, (_, index) => 50100 + index);
        await Promise.all(ids.map((id) => reserve(ana, 'Sales App', table(id, `Table ${id}`))));
        assert.deepStrictEqual(Object.keys(devOps.readJson(TABLES)).map(Number), ids);
        assert.strictEqual(devOps.refusedPushes, 0);
    });

    it('does not create a commit when nothing changed', async () => {
        await reserve(ana, 'Sales App', table(50100, 'Loyalty'));
        await reserve(ana, 'Sales App', table(50100, 'Loyalty'));
        assert.strictEqual(devOps.commits.length, 1);
    });

    it('changes the ID and the type in a single commit', async () => {
        const old = table(50100, 'Loyalty');
        await reserve(ana, 'Sales App', old);
        const current: RegistryItem = { ...old, file: objectsFile('page'), scope: 'page', id: 50105 };
        await ana.save({ app: 'Sales App', user: ANA, previous: [old], current: [current], renamedTables: [], removed: [old] });

        assert.deepStrictEqual(devOps.readJson(TABLES), {});
        assert.deepStrictEqual(Object.keys(devOps.readJson('/objects/page.json')), ['50105']);
        assert.strictEqual(devOps.commits.length, 2);
    });

    it('accepts the rename of an object', async () => {
        const old = table(50100, 'Loyalty');
        await reserve(ana, 'Sales App', old);
        const conflicts = await ana.save({ app: 'Sales App', user: ANA, previous: [old], current: [table(50100, 'Points')], renamedTables: [], removed: [] });
        assert.deepStrictEqual(conflicts, []);
        assert.strictEqual(devOps.readJson(TABLES)[50100].name, 'Points');
    });

    it("never releases another object's ID", async () => {
        await reserve(ana, 'Sales App', table(50100, 'Loyalty'));
        const rejected = table(50100, 'Credit');
        await rui.save({ app: 'Finance App', user: RUI, previous: [rejected], current: [table(50101, 'Credit')], renamedTables: [], removed: [rejected] });
        assert.deepStrictEqual(Object.keys(devOps.readJson(TABLES)), ['50100', '50101']);
    });

    it('keeps the creator when someone else saves or renames the object', async () => {
        const old = table(50100, 'Loyalty');
        await reserve(ana, 'Sales App', old);
        await reserve(rui, 'Sales App', old, RUI);
        assert.strictEqual(devOps.commits.length, 1);

        await rui.save({ app: 'Sales App', user: RUI, previous: [old], current: [table(50100, 'Points')], renamedTables: [], removed: [] });
        assert.strictEqual(devOps.readJson(TABLES)[50100].createdBy, ANA);
    });

    it('does not guess the creator of an entry that has none', async () => {
        devOps.addCommit({ [TABLES]: '{"50100":{"name":"Loyalty","app":"Sales App"}}' });
        await reserve(ana, 'Sales App', table(50100, 'Loyalty'));
        assert.strictEqual(devOps.readJson(TABLES)[50100].createdBy, undefined);
    });

    it('stores the extended object', async () => {
        await reserve(ana, 'Sales App', { ...table(50100, 'Customer Ext'), file: objectsFile('tableextension'), extends: 'Customer' });
        assert.strictEqual(devOps.readJson('/objects/tableextension.json')[50100].extends, 'Customer');
    });

    it('fails, instead of suggesting an ID, when the registry cannot be read', async () => {
        await reserve(ana, 'Sales App', table(50100, 'Loyalty'));
        devOps.forcedResponse = () => Response.json({ message: 'Unavailable' }, { status: 503 });
        await assert.rejects(ana.getNextId(TABLES, 50100, 50199), /503: Unavailable/);

        devOps.forcedResponse = () => new Response('<html>Sign in</html>', { status: 203 });
        await assert.rejects(ana.getNextId(TABLES, 50100, 50199), /did not accept the Microsoft account/);

        devOps.forcedResponse = undefined;
        devOps.addCommit({ [TABLES]: '{ broken' });
        await assert.rejects(reserve(ana, 'Sales App', table(50101, 'Other')), /not valid JSON/);
    });

    it('fails when the range is full, the repository is missing or every push is refused', async () => {
        await reserve(ana, 'Sales App', table(50100, 'Loyalty'));
        await assert.rejects(ana.getNextId(TABLES, 50100, 50100), /no more available IDs/);

        const push = DevOpsClient.prototype.push;
        DevOpsClient.prototype.push = async () => false;
        try {
            await assert.rejects(reserve(ana, 'Sales App', table(50101, 'Other')), /changed by someone else/);
        } finally {
            DevOpsClient.prototype.push = push;
        }

        devOps.forcedResponse = () => Response.json({}, { status: 404 });
        await assert.rejects(createRegistry().getEntries([TABLES]), /'al-object-control' was not found/);
    }).timeout(10_000);

    describe('fields', () => {
        const CUSTOMER = fieldsFile('Customer');

        it('detects the same ID in two apps that extend the same table', async () => {
            await reserve(ana, 'Sales App', field(50100, 'Loyalty Level'));
            const conflicts = await reserve(rui, 'Finance App', field(50100, 'Credit Notes'));

            assert.deepStrictEqual(conflicts.map(({ reservedBy }) => reservedBy),
                [{ name: 'Loyalty Level', app: 'Sales App', object: 'tableextension 50100', createdBy: ANA }]);
            assert.deepStrictEqual(await reserve(rui, 'Finance App', field(50100, 'Credit Notes', 'Vendor')), []);
        });

        it('does not suggest IDs that are only in the editor', async () => {
            await reserve(ana, 'Sales App', field(50100, 'Loyalty Level'));
            assert.strictEqual(await ana.getNextId(CUSTOMER, 50100, 50199, [50101, 50103]), 50102);
        });

        it('keeps the ID of a deleted field reserved until it is released manually', async () => {
            const loyalty = field(50100, 'Loyalty Level');
            await reserve(ana, 'Sales App', loyalty);
            await ana.save({ app: 'Sales App', user: ANA, previous: [loyalty], current: [], removed: [loyalty], renamedTables: [] });

            assert.strictEqual(devOps.readJson(CUSTOMER)[50100].status, 'retired');
            assert.strictEqual(await ana.getNextId(CUSTOMER, 50100, 50199), 50101);
            assert.strictEqual((await reserve(ana, 'Sales App', field(50100, 'Other'))).length, 1);

            await rui.releaseRetired(CUSTOMER, ['50100'], 'Finance App');
            assert.strictEqual(await ana.getNextId(CUSTOMER, 50100, 50199), 50101);
            await ana.releaseRetired(CUSTOMER, ['50100'], 'Sales App');
            assert.strictEqual(await ana.getNextId(CUSTOMER, 50100, 50199), 50100);
        });

        it('activates a deleted field that is added again', async () => {
            const loyalty = field(50100, 'Loyalty Level');
            await reserve(ana, 'Sales App', loyalty);
            await ana.save({ app: 'Sales App', user: ANA, previous: [], current: [], removed: [loyalty], renamedTables: [] });
            assert.deepStrictEqual(await reserve(rui, 'Sales App', loyalty, RUI), []);
            assert.strictEqual(devOps.readJson(CUSTOMER)[50100].status, undefined);
            assert.strictEqual(devOps.readJson(CUSTOMER)[50100].createdBy, ANA);

            await ana.releaseRetired(CUSTOMER, ['50100'], 'Sales App'); // It's in use, so nothing happens.
            assert.ok(devOps.readJson(CUSTOMER)[50100]);
        });

        it('moves all the fields when the table is renamed', async () => {
            const [from, to] = [table(50100, 'Loyalty'), table(50100, 'Points')];
            await reserve(ana, 'Sales App', from);
            await reserve(ana, 'Sales App', field(1, 'Code', 'Loyalty'));
            await reserve(rui, 'Finance App', field(50100, 'Amount', 'Loyalty'));

            const code = field(1, 'Code', 'Points');
            const conflicts = await ana.save({
                app: 'Sales App', user: ANA, previous: [from, code], current: [to, code], removed: [], renamedTables: [{ from, to }]
            });
            assert.deepStrictEqual(conflicts, []);
            assert.deepStrictEqual(devOps.readJson(fieldsFile('Loyalty')), {});
            assert.deepStrictEqual(Object.keys(devOps.readJson(fieldsFile('Points'))), ['1', '50100']);
            assert.strictEqual(devOps.comments.at(-1), 'Rename table Loyalty to Points, Update table 50100 (Sales App)');
        });
    });
});

function createRegistry(): IdRegistry {
    const location = { organization: 'org', project: 'Client A', repository: 'al-object-control' };
    return new IdRegistry(new DevOpsClient(location, async () => 'token'));
}

function table(id: number, name: string): RegistryItem {
    return { kind: 'object', file: TABLES, scope: 'table', id, name, idOffset: 0 };
}

function reserve(registry: IdRegistry, app: string, object: RegistryItem, user = app === 'Sales App' ? ANA : RUI) {
    return registry.save({ app, user, previous: [], current: [object], renamedTables: [], removed: [] });
}

function field(id: number, name: string, tableName = 'Customer'): RegistryItem {
    return { kind: 'field', file: fieldsFile(tableName), scope: tableName, id, name, idOffset: 0, object: 'tableextension 50100' };
}
