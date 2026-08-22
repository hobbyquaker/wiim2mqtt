/**
 * Tests against a real capture (test/fixtures/capture.log = output of scripts/dump.js on a
 * WiiM Pro Plus, firmware Linkplay.4.8.814734, 2026-08-22).
 */
import {test, describe} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {parseMetadata, parsePropertySet, parseLastChange} from '../lib/didl.js';
import {normalizePlayerStatus, normalizeMetaInfo, normalizePresetInfo, normalizeSlaveList} from '../lib/api.js';
import {Device} from '../lib/device.js';

const capture = JSON.parse(fs.readFileSync(new URL('./fixtures/capture.log', import.meta.url), 'utf8'));
const silentLog = {debug() {}, info() {}, warn() {}, error() {}};

describe('real capture: http api', () => {
    test('getPlayerStatus decodes hex and has totlen 0 for streaming services', () => {
        const s = normalizePlayerStatus(capture.api.getPlayerStatus);
        assert.equal(s.title, 'Tausend Tattoos [Explicit]');
        assert.equal(s.artist, 'Sido');
        assert.equal(s.album, 'Kronjuwelen [Explicit]');
        assert.equal(s.totlen, 0);
        assert.equal(s.plicount, 107);
        assert.equal(s.vol, 16);
        assert.equal(s.mute, false);
    });

    test('getMetaInfo', () => {
        const m = normalizeMetaInfo(capture.api.getMetaInfo);
        assert.equal(m.title, 'Tausend Tattoos [Explicit]');
        assert.equal(m.albumArt, 'https://m.media-amazon.com/images/I/51cRecHU3oL.jpg');
        assert.equal(m.sampleRate, 44100);
        assert.equal(m.bitDepth, 16);
        assert.equal(m.bitrate, 1073);
    });

    test('getPresetInfo: "unknow" placeholders become empty strings', () => {
        const p = normalizePresetInfo(capture.api.getPresetInfo);
        assert.equal(p.length, 3);
        assert.deepEqual(p[0], {number: 1, name: 'Soundcloud', url: '', source: 'SoundCloud', pic: ''});
        assert.match(p[2].pic, /^http:\/\/cdn-profiles\.tunein\.com/);
    });

    test('getSlaveList without slaves', () => {
        assert.deepEqual(normalizeSlaveList(capture.api['multiroom:getSlaveList']), []);
    });

    test('getStatusEx → device items', async () => {
        const device = new Device({api: {baseUrl: 'x', close() {}}, log: silentLog});
        device.running = true;
        device.applyStatusEx(capture.api.getStatusEx);
        assert.equal(device.get('device_name'), 'Hobbyraum-WiiM');
        assert.equal(device.get('model'), 'WiiM_Pro_Plus');
        assert.equal(device.get('firmware'), 'Linkplay.4.8.814734');
        assert.equal(device.get('ip'), '172.16.23.189'); // wired: eth0 set, apcli0 0.0.0.0
        assert.equal(device.get('mac'), 'C0:F5:35:79:F3:38');
        assert.equal(device.get('rssi'), undefined); // wired: RSSI 0 without BSSID
        assert.equal(device.get('update_available'), true);
        assert.deepEqual(device.get('firmware_update'), {
            installed_version: 'Linkplay.4.8.814734',
            latest_version: 'Linkplay.4.8.826752',
        });
        assert.equal(device.get('group_role'), 'standalone');
        await device.stop();
    });
});

describe('real capture: upnp', () => {
    test('GetInfoEx metadata: res@duration in milliseconds, quality HD, uri', () => {
        const t = parseMetadata(capture.upnp.GetInfoEx.metadata);
        assert.equal(t.title, 'Tausend Tattoos [Explicit]');
        assert.equal(t.artist, 'Sido');
        assert.equal(t.album, 'Kronjuwelen [Explicit]');
        assert.equal(t.albumArt, 'https://m.media-amazon.com/images/I/51cRecHU3oL.jpg');
        assert.equal(t.quality, 'HD');
        assert.equal(t.sampleRate, 44100);
        assert.equal(t.bitDepth, 16);
        assert.equal(t.bitrate, 1073);
        assert.equal(t.duration, 205);
        assert.match(t.uri, /^wiimu_search:/);
        assert.equal(t.originSource, '');
    });

    test('applyInfoEx seeds the whole playback state', async () => {
        const device = new Device({api: {baseUrl: 'x', close() {}}, log: silentLog, now: () => 1000});
        device.running = true;
        device.applyInfoEx(capture.upnp.GetInfoEx);
        assert.equal(device.get('play_state'), 'playing');
        assert.equal(device.get('duration'), 205);
        assert.equal(device.get('position'), 43);
        assert.equal(device.get('volume'), 16);
        assert.equal(device.get('mute'), false);
        assert.equal(device.get('repeat'), 'off');
        assert.equal(device.get('shuffle'), false);
        assert.equal(device.get('origin_source'), 'Prime'); // from TrackSource, DIDL has no song:originSource
        assert.equal(device.get('source'), undefined); // SONGLIST-NETWORK is not a physical input
        await device.stop();
    });

    test('initial AVTransport event', async () => {
        const event = capture.upnp.events.find((e) => e.service === 'AVTransport');
        const vars = parsePropertySet(event.raw);
        const lc = parseLastChange(vars.LastChange);
        assert.equal(lc.TransportState, 'PLAYING');
        assert.equal(lc.NumberOfTracks, '107');
        assert.equal(lc.CurrentTrack, '22');
        assert.equal(lc.CurrentTrackDuration, '00:03:25');
        assert.match(
            lc.CurrentTrackURI,
            /^https:\/\/d17vo8z6jop21h\.cloudfront\.net\/api\/DashDrm\.mpd\?dmid=200000305062359&ld=true/,
        );
        const t = parseMetadata(lc.CurrentTrackMetaData);
        assert.equal(t.title, 'Tausend Tattoos [Explicit]');
        assert.equal(t.bitrate, 1073);
        assert.equal(t.duration, 205);

        const device = new Device({api: {baseUrl: 'x', close() {}}, log: silentLog, now: () => 1000});
        device.running = true;
        device.connected = true;
        device.onEvent({service: 'AVTransport', variables: lc});
        assert.equal(device.get('play_state'), 'playing');
        assert.equal(device.get('title'), 'Tausend Tattoos [Explicit]');
        assert.equal(device.get('queue_length'), 107);
        assert.equal(device.get('queue_index'), 22);
        assert.equal(device.get('duration'), 205);
        await device.stop();
    });

    test('initial RenderingControl event', () => {
        const event = capture.upnp.events.find((e) => e.service === 'RenderingControl');
        const lc = parseLastChange(parsePropertySet(event.raw).LastChange);
        assert.equal(lc.Volume, '16');
        assert.equal(lc.Mute, '0');
    });

    test('PlayQueue event without InstanceID does not throw', () => {
        const event = capture.upnp.events.find((e) => e.service === 'PlayQueue');
        assert.deepEqual(parseLastChange(parsePropertySet(event.raw).LastChange), {});
    });
});
