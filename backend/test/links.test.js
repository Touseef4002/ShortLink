const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Link = require('../models/Link');
const Analytics = require('../models/Analytics');
const { getAnalyticsSummary } = require('../controllers/analyticsController');
const { createLink, redirectLink } = require('../controllers/linkController');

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

test('generated links omit the unique alias field', async () => {
    const body = { originalUrl: 'https://example.com' };
    const res = {
        status(code) { this.statusCode = code; return this; },
        json() {}
    };
    for (let i = 0; i < 2; i++) {
        await createLink({ body, user }, res);
        assert.equal(res.statusCode, 201);
    }
    assert.equal(await Link.countDocuments({ userId: user._id, customAlias: { $exists: false } }), 2);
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
