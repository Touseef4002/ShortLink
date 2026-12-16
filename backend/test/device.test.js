const test = require('node:test');
const assert = require('node:assert/strict');
const Analytics = require('../models/Analytics');
const { parseDeviceInfo } = require('../utils/geoLocation');

test('missing and unsupported devices produce valid analytics', () => {
    for (const agent of ['', 'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0)']) {
        const info = parseDeviceInfo(agent);
        assert.equal(info.device, 'unknown');
        const visit = new Analytics(info);
        assert.equal(visit.validateSync(['device']), undefined);
    }
    assert.equal(parseDeviceInfo('Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)').device, 'mobile');
});
