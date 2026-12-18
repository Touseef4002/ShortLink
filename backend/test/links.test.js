const { before, after, test } = require('node:test');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Link = require('../models/Link');
const Analytics = require('../models/Analytics');
const { getAnalyticsSummary, getDashboardStats } = require('../controllers/analyticsController');
const { getAllLinks, redirectLink } = require('../controllers/linkController');

const user = { _id: new mongoose.Types.ObjectId() };

before(async () => {
    const port = process.env.TEST_MONGO_PORT || 27017;
    await mongoose.connect(`mongodb://127.0.0.1:${port}/shortlink_test_${user._id}`);
    await Link.init();
});

after(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
});

test('registered users can create and follow generated and custom links', async (t) => {
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'local-test-only';
    const app = require('../server');
    const server = app.listen(0, '127.0.0.1');
    t.after(() => server.close());
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}`;
    process.env.BASE_URL = base;
    const headers = { 'Content-Type': 'application/json' };
    const signup = await fetch(base + '/api/auth/register', {
        method: 'POST', headers,
        body: JSON.stringify({ name: 'Test User', email: 'test@example.com', password: 'test-password' })
    });
    assert.equal(signup.status, 201);
    const { data: account } = await signup.json();
    headers.Authorization = `Bearer ${account.token}`;

    const aliases = [undefined, undefined, 'Ab_', 'long-alias-123456789'];
    for (const [index, customAlias] of aliases.entries()) {
        const originalUrl = `https://example.com/${index}`;
        const created = await fetch(base + '/api/links', {
            method: 'POST', headers, body: JSON.stringify({ originalUrl, customAlias })
        });
        assert.equal(created.status, 201);
        const { data } = await created.json();
        assert.equal(data.customAlias, customAlias);
        if (customAlias) assert.equal(data.shortCode, customAlias);
        const redirect = await fetch(data.shortUrl, { redirect: 'manual' });
        assert.equal(redirect.status, 302);
        assert.equal(redirect.headers.get('location'), originalUrl);
    }
    assert.equal(await Link.countDocuments({ userId: account._id, customAlias: { $exists: false } }), 2);
    const missing = await fetch(base + '/missing-link', { redirect: 'manual' });
    assert.equal(missing.status, 404);
});

test('page boundaries, search, filters and totals are scoped to the owner', async () => {
    const owner = { _id: new mongoose.Types.ObjectId() };
    await Link.insertMany(Array.from({ length: 11 }, (_, i) => ({
        userId: owner._id,
        shortCode: 'item-' + i,
        originalUrl: 'https://example.com/' + i,
        title: i === 0 ? 'Older [link]' : 'Other',
        createdAt: new Date(Date.now() - (10 - i) * 86400000),
        clicks: i === 0 ? 12 : 0
    })));
    const res = {
        status(code) { this.code = code; return this; },
        json(body) { this.body = body; }
    };
    const list = async (query) => {
        await getAllLinks({ user: owner, query }, res);
        return res.body;
    };
    const first = await list({ page: '1' });
    assert.equal(first.count, 10);
    assert.equal(first.pages, 2);
    assert.equal(first.total, 11);
    assert.equal((await list({ page: '2' })).data[0].shortCode, 'item-0');
    assert.equal((await list({ page: '1', search: '[LINK]' })).total, 1);
    assert.equal((await list({ page: '1', filter: 'most-clicked' })).total, 1);
    assert.equal((await list({ page: '1', order: 'asc' })).data[0].shortCode, 'item-0');
    assert.equal((await list({})).count, 11);
    await list({ page: '0' });
    assert.equal(res.code, 400);
    await getDashboardStats({ user: owner }, res);
    assert.equal(res.body.data.totalLinks, 11);
    assert.equal(res.body.data.totalClicks, 12);
    assert.equal(res.body.data.mostPopularLink.shortCode, 'item-0');
});

test('concurrent redirects each count one click', async (t) => {
    t.mock.method(Analytics, 'create', async () => {});
    const link = await Link.create({
        userId: user._id, shortCode: 'parallel', originalUrl: 'https://example.org'
    });
    const req = {
        params: { shortCode: link.shortCode },
        headers: {},
        connection: { remoteAddress: '127.0.0.1' }
    };
    const res = { redirect(url) { assert.equal(url, link.originalUrl); } };
    await Promise.all([redirectLink(req, res), redirectLink(req, res)]);
    assert.equal((await Link.findById(link._id)).clicks, 2);
});

test('summary keeps lifetime counts and limits only the daily trend to 30 days', async () => {
    const link = await Link.create({
        userId: user._id, shortCode: 'summary', originalUrl: 'https://example.org'
    });
    const req = { user, params: { linkId: link.id } };
    const res = {
        status(code) { assert.equal(code, 200); return this; },
        json({ data }) { this.summary = data; }
    };
    await getAnalyticsSummary(req, res);
    assert.equal(res.summary.totalClicks, 0);
    assert.equal(res.summary.uniqueVisitors, 0);
    assert.deepEqual(res.summary.recentClicks, []);

    const now = new Date();
    const day = 86400000;
    const visit = { linkId: link._id, country: 'India', ipHash: 'visitor' };
    await Analytics.insertMany([
        { ...visit, timestamp: now },
        { ...visit, timestamp: new Date(now - day) },
        { ...visit, ipHash: 'older', timestamp: new Date(now - 31 * day) },
        { linkId: link._id, timestamp: now, country: '' },
        { ...visit, linkId: new mongoose.Types.ObjectId() }
    ]);
    await getAnalyticsSummary(req, res);
    assert.equal(res.summary.totalClicks, 4);
    assert.equal(res.summary.uniqueVisitors, 2);
    assert.deepEqual(res.summary.byCountry, [{ name: 'India', count: 3 }, { name: 'Unknown', count: 1 }]);
    assert.deepEqual(res.summary.recentClicks, [
        { date: new Date(now - day).toISOString().slice(0, 10), count: 1 },
        { date: now.toISOString().slice(0, 10), count: 2 }
    ]);
});
