import * as assert from 'assert';
import { afterEach, beforeEach, describe, it } from 'mocha';
import { AlObject } from '../al/al-parser';
import { DevOpsClient } from '../devops/devops-client';
import { ObjectRegistry } from '../registry/object-registry';
import { FakeDevOps } from './fake-devops';

const TABLES = '/objects/table.json';
const ANA = 'ana@contoso.com';
const RUI = 'rui@contoso.com';

describe('ObjectRegistry', () => {
    const originalFetch = globalThis.fetch;
    let devOps: FakeDevOps;
    let ana: ObjectRegistry;
    let rui: ObjectRegistry;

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
        assert.strictEqual(await rui.getNextId('table', 50100, 50199), 50101);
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
        const current: AlObject = { ...old, type: 'page', id: 50105 };
        await ana.save({ app: 'Sales App', user: ANA, previous: [old], current: [current], toRelease: [old] });

        assert.deepStrictEqual(devOps.readJson(TABLES), {});
        assert.deepStrictEqual(Object.keys(devOps.readJson('/objects/page.json')), ['50105']);
        assert.strictEqual(devOps.commits.length, 2);
    });

    it('accepts the rename of an object', async () => {
        const old = table(50100, 'Loyalty');
        await reserve(ana, 'Sales App', old);
        const conflicts = await ana.save({ app: 'Sales App', user: ANA, previous: [old], current: [table(50100, 'Points')], toRelease: [] });
        assert.deepStrictEqual(conflicts, []);
        assert.strictEqual(devOps.readJson(TABLES)[50100].name, 'Points');
    });

    it("never releases another object's ID", async () => {
        await reserve(ana, 'Sales App', table(50100, 'Loyalty'));
        const rejected = table(50100, 'Credit');
        await rui.save({ app: 'Finance App', user: RUI, previous: [rejected], current: [table(50101, 'Credit')], toRelease: [rejected] });
        assert.deepStrictEqual(Object.keys(devOps.readJson(TABLES)), ['50100', '50101']);
    });

    it('keeps the creator when someone else saves or renames the object', async () => {
        const old = table(50100, 'Loyalty');
        await reserve(ana, 'Sales App', old);
        await reserve(rui, 'Sales App', old, RUI);
        assert.strictEqual(devOps.commits.length, 1);

        await rui.save({ app: 'Sales App', user: RUI, previous: [old], current: [table(50100, 'Points')], toRelease: [] });
        assert.strictEqual(devOps.readJson(TABLES)[50100].createdBy, ANA);
    });

    it('does not guess the creator of an entry that has none', async () => {
        devOps.addCommit({ [TABLES]: '{"50100":{"name":"Loyalty","app":"Sales App"}}' });
        await reserve(ana, 'Sales App', table(50100, 'Loyalty'));
        assert.strictEqual(devOps.readJson(TABLES)[50100].createdBy, undefined);
    });

    it('stores the extended object', async () => {
        await reserve(ana, 'Sales App', { ...table(50100, 'Customer Ext'), type: 'tableextension', extends: 'Customer' });
        assert.strictEqual(devOps.readJson('/objects/tableextension.json')[50100].extends, 'Customer');
    });

    it('fails, instead of suggesting an ID, when the registry cannot be read', async () => {
        await reserve(ana, 'Sales App', table(50100, 'Loyalty'));
        devOps.forcedResponse = () => Response.json({ message: 'Unavailable' }, { status: 503 });
        await assert.rejects(ana.getNextId('table', 50100, 50199), /503: Unavailable/);

        devOps.forcedResponse = () => new Response('<html>Sign in</html>', { status: 203 });
        await assert.rejects(ana.getNextId('table', 50100, 50199), /did not accept the Microsoft account/);

        devOps.forcedResponse = undefined;
        devOps.addCommit({ [TABLES]: '{ broken' });
        await assert.rejects(reserve(ana, 'Sales App', table(50101, 'Other')), /not valid JSON/);
    });

    it('fails when the range is full, the repository is missing or every push is refused', async () => {
        await reserve(ana, 'Sales App', table(50100, 'Loyalty'));
        await assert.rejects(ana.getNextId('table', 50100, 50100), /no more available IDs/);

        const push = DevOpsClient.prototype.push;
        DevOpsClient.prototype.push = async () => false;
        try {
            await assert.rejects(reserve(ana, 'Sales App', table(50101, 'Other')), /changed by someone else/);
        } finally {
            DevOpsClient.prototype.push = push;
        }

        devOps.forcedResponse = () => Response.json({}, { status: 404 });
        await assert.rejects(createRegistry().getEntries('table'), /'al-object-control' was not found/);
    }).timeout(10_000);
});

function createRegistry(): ObjectRegistry {
    const location = { organization: 'org', project: 'Client A', repository: 'al-object-control' };
    return new ObjectRegistry(new DevOpsClient(location, async () => 'token'));
}

function table(id: number, name: string): AlObject {
    return { type: 'table', id, name, idOffset: 0 };
}

function reserve(registry: ObjectRegistry, app: string, object: AlObject, user = app === 'Sales App' ? ANA : RUI) {
    return registry.save({ app, user, previous: [], current: [object], toRelease: [] });
}
