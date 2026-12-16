const { before, after, test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Link = require('../models/Link');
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
    const Analytics = require('../models/Analytics');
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
