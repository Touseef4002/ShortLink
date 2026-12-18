const test = require('node:test');
const assert = require('node:assert/strict');
const Mailjet = require('node-mailjet');
const User = require('../models/User');
const logger = require('../utils/logger');
const { forgotPassword } = require('../controllers/authController');
const { sendPasswordResetEmail } = require('../utils/email');

test('reset email contains the frontend URL and the recipient’s reset link', async (t) => {
    process.env.FRONTEND_URL = 'https://example.com/';
    let message;
    t.mock.method(Mailjet, 'apiConnect', () => ({
        post: () => ({
            request: async ({ Messages }) => {
                [message] = Messages;
                return { body: { Messages: [{ Status: 'success', To: [{ MessageID: 123 }] }] } };
            }
        })
    }));
    const result = await sendPasswordResetEmail('test@example.com', 'test-token', 'Test');
    assert.equal(result.success, true);
    assert.equal(message.To[0].Email, 'test@example.com');
    assert.ok(message.HTMLPart.includes('href="https://example.com"'));
    assert.ok(message.HTMLPart.includes('href="https://example.com/reset-password/test-token"'));
});

test('mail failures are logged and the public response stays neutral', async (t) => {
    const user = new User({ email: 'test@example.com' });
    t.mock.method(user, 'save', async () => {});
    const find = t.mock.method(User, 'findOne', async () => user);
    t.mock.method(Mailjet, 'apiConnect', () => { throw new Error('Mail unavailable'); });
    const log = t.mock.method(logger, 'error', () => {});
    const responses = [];
    const req = { body: { email: user.email } };
    const res = {
        status(code) { assert.equal(code, 200); return this; },
        json(body) { responses.push(body); }
    };
    await forgotPassword(req, res);
    find.mock.mockImplementation(async () => null);
    await forgotPassword(req, res);
    assert.equal(log.mock.callCount(), 1);
    assert.equal(responses.length, 2);
    assert.deepEqual(responses[0], responses[1]);
});
