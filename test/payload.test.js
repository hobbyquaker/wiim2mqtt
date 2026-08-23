/**
 * The payload conventions index.js relies on — provided by mqtt-interfaces-core, pinned here so a
 * core upgrade that changes them is noticed: {val, ts, lc} status envelopes (default), plain values
 * with --no-json-payloads, position as a non-retained event, and tolerant set payload parsing.
 */
import {test, describe} from 'node:test';
import assert from 'node:assert/strict';
import {StatusTracker, parsePayload, toBoolean, toVolume, clampInt} from 'mqtt-interfaces-core';

describe('status payloads', () => {
    test('json envelope with ts and lc', () => {
        let t = 1000;
        const s = new StatusTracker({json: true, now: () => t});
        assert.deepEqual(s.update('volume', 12), {payload: {val: 12, ts: 1000, lc: 1000}, changed: true});
        t = 2000;
        assert.deepEqual(s.update('volume', 12).payload, {val: 12, ts: 2000, lc: 1000});
        t = 3000;
        assert.deepEqual(s.update('volume', 13).payload, {val: 13, ts: 3000, lc: 3000});
        assert.equal(s.get('volume'), 13);
    });

    test('plain values with --no-json-payloads, lists and objects compare by value', () => {
        const s = new StatusTracker({json: false});
        assert.deepEqual(s.update('source_list', ['wifi', 'bluetooth']), {
            payload: ['wifi', 'bluetooth'],
            changed: true,
        });
        assert.equal(s.update('source_list', ['wifi', 'bluetooth']).changed, false);
        assert.equal(s.update('preset_list', [{number: 1, name: 'a'}]).changed, true);
        assert.equal(s.update('preset_list', [{number: 1, name: 'a'}]).changed, false);
    });

    test('position is an event: tracked but not re-published after a reconnect', () => {
        const s = new StatusTracker({json: true});
        s.update('position', 42, {retain: false});
        s.update('volume', 5);
        assert.equal(s.isRetained('position'), false);
        assert.equal(s.isRetained('volume'), true);
        assert.equal(s.get('position'), 42);
        assert.equal(s.payload('volume').val, 5);
    });
});

describe('set payloads', () => {
    test('plain, json and {val} envelopes', () => {
        assert.equal(parsePayload('12'), 12);
        assert.equal(parsePayload('{"val": 12}'), 12);
        assert.equal(parsePayload(Buffer.from('{"val": "Radio One"}')), 'Radio One');
        assert.equal(parsePayload('true'), true);
        assert.equal(parsePayload('1:30'), '1:30');
        assert.equal(parsePayload(''), undefined);
        assert.deepEqual(parsePayload('[1,2]'), [1, 2]);
    });

    test('tolerant booleans and volumes', () => {
        for (const v of [true, 1, '1', 'on', 'ON', 'yes']) {
            assert.equal(toBoolean(v), true, String(v));
        }
        for (const v of [false, 0, '0', 'off', 'no']) {
            assert.equal(toBoolean(v), false, String(v));
        }
        assert.equal(toBoolean('maybe'), undefined);
        assert.equal(toVolume('150'), 100);
        assert.equal(toVolume(12.6), 13);
        assert.equal(toVolume('loud'), undefined);
        assert.equal(clampInt(-3, 0, 100), 0);
    });
});
