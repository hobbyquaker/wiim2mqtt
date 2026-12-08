import {test, describe, before, after, beforeEach, afterEach} from 'node:test';
import assert from 'node:assert/strict';

import {Device} from '../lib/device.js';
import {HttpApi} from '../lib/api.js';
import {UpnpClient} from '../lib/upnp.js';
import {createMockWiim} from '../scripts/mock-wiim.js';

function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(fn, timeout = 4000, step = 25) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
        if (fn()) {
            return;
        }
        await wait(step);
    }
    throw new Error('condition not met within ' + timeout + ' ms');
}

const silentLog = {debug() {}, info() {}, warn() {}, error() {}};

describe('Device against the mock', () => {
    let mock;
    let device;
    let changes;

    before(async () => {
        mock = await createMockWiim();
    });
    after(async () => {
        await mock.close();
    });

    beforeEach(() => {
        changes = [];
    });

    afterEach(async () => {
        if (device) {
            await device.stop();
            device = undefined;
        }
    });

    function create({upnp = true, ...extra} = {}) {
        const api = new HttpApi({baseUrl: mock.apiUrl, timeout: 1000});
        const upnpClient = upnp
            ? new UpnpClient({host: '127.0.0.1', port: mock.upnpPort, callbackHost: '127.0.0.1'})
            : null;
        device = new Device({api, upnp: upnpClient, log: silentLog, ...extra});
        device.on('change', (item, value, opts) => changes.push({item, value, retain: opts.retain !== false}));
        return device;
    }

    test('seeds state from http + upnp and reports connected', async () => {
        mock.setTrack({title: 'Seed Song', artist: 'Seed Artist', album: 'Seed Album', uri: 'http://x/seed.flac'});
        mock.setStatus('play');
        mock.state.vol = 33;
        create();
        const connected = [];
        device.on('connected', (c) => connected.push(c));
        await device.start();
        assert.deepEqual(connected, [true]);
        assert.equal(device.get('device_name'), 'Mock WiiM');
        assert.equal(device.get('model'), 'WiiM_Pro');
        assert.equal(device.get('firmware'), 'Linkplay.4.8.700000');
        assert.equal(device.get('uuid'), 'FF31F09EA1B2C3D4E5F6A7B8');
        assert.equal(device.get('mac'), '00:11:22:33:44:55');
        assert.equal(device.get('ip'), '127.0.0.1');
        assert.equal(device.get('rssi'), -52);
        assert.equal(device.get('play_state'), 'playing');
        assert.equal(device.get('title'), 'Seed Song');
        assert.equal(device.get('artist'), 'Seed Artist');
        assert.equal(device.get('album_art'), 'http://art.example/cover.jpg');
        assert.equal(device.get('quality'), 'LOSSLESS');
        assert.equal(device.get('sample_rate'), 44100);
        assert.equal(device.get('bit_depth'), 16);
        assert.equal(device.get('bitrate'), 1411);
        assert.equal(device.get('duration'), 205);
        assert.equal(device.get('volume'), 33);
        assert.equal(device.get('mute'), false);
        assert.equal(device.get('source'), 'wifi');
        assert.equal(device.get('repeat'), 'off');
        assert.equal(device.get('shuffle'), false);
        assert.equal(device.get('queue_length'), 1);
        assert.equal(device.get('preset_max'), 20);
        assert.equal(device.get('preset_list').length, 2);
        assert.equal(device.get('group_role'), 'standalone');
        assert.deepEqual(device.get('group_slaves'), []);
        assert.ok(Array.isArray(device.get('source_list')) && device.get('source_list').includes('bluetooth'));
        await until(() => device.mode === 'events');
        assert.equal(device.get('upnp'), 'events');
    });

    test('upnp events drive state; stop clears track; position interpolates', async () => {
        mock.setStatus('stop');
        create({positionInterval: 0.05});
        await device.start();
        await until(() => device.mode === 'events');
        assert.equal(device.get('play_state'), 'stopped');
        assert.equal(device.get('title'), '');

        mock.setTrack({title: 'Event Song', artist: 'E', album: 'A', uri: 'http://x/e.flac'});
        mock.setStatus('play');
        await until(() => device.get('title') === 'Event Song' && device.get('play_state') === 'playing');
        assert.equal(device.get('bit_depth'), 16);
        changes = [];
        await wait(150);
        const positions = changes.filter((c) => c.item === 'position');
        assert.ok(positions.length >= 2, 'position published while playing');
        assert.ok(positions.every((p) => p.retain === false));

        mock.setVolume(77);
        await until(() => device.get('volume') === 77);

        mock.setStatus('stop');
        await until(() => device.get('play_state') === 'stopped');
        assert.equal(device.get('title'), '');
        assert.equal(device.get('album_art'), '');
        // album_art_url keeps the last cover: an image entity cannot take an empty URL
        assert.equal(device.get('album_art_url'), 'http://art.example/cover.jpg');
        assert.equal(device.get('sample_rate'), null);
        assert.equal(device.get('duration'), 0);
        changes = [];
        await wait(120);
        assert.equal(changes.filter((c) => c.item === 'position').length, 0, 'no position updates while stopped');
    });

    test('polling-only mode without upnp picks up changes', async () => {
        mock.setStatus('stop');
        create({upnp: false, pollInterval: 0.2});
        await device.start();
        assert.equal(device.mode, 'off');
        assert.equal(device.get('upnp'), 'off');
        mock.silently(() => {
            mock.setTrack({title: 'Polled', artist: '', album: '', uri: 'http://x/p.flac'});
            mock.setStatus('play');
        });
        await until(() => device.get('play_state') === 'playing', 6000);
        await until(() => device.get('title') === 'Polled', 3000);
        await until(() => device.get('sample_rate') === 44100, 3000);
    });

    test('missed events degrade to polling and resubscribe', async () => {
        mock.setStatus('stop');
        const now = {t: Date.now()};
        create({pollInterval: 0.2, now: () => now.t});
        await device.start();
        await until(() => device.mode === 'events');
        now.t += 6000; // past the post-subscribe grace period
        for (let i = 0; i < 3; i++) {
            mock.silently(() => {
                mock.state.vol = 10 + i;
            });
            await device.pollStatus({});
            now.t += 1000;
        }
        assert.equal(device.mode, 'polling');
        assert.equal(device.get('upnp'), 'polling');
        await until(() => device.upnp.subscribed, 4000);
        // still polling until the quiet period passed
        device.evaluateMode();
        assert.equal(device.mode, 'polling');
        now.t += 11 * 60 * 1000;
        device.evaluateMode();
        assert.equal(device.mode, 'events');
    });

    test('commands, verify and multiroom role', async () => {
        mock.setStatus('stop');
        create();
        await device.start();
        assert.equal(await device.command('setPlayerCmd:vol:41'), 'OK');
        await until(() => device.get('volume') === 41);
        const warnings = [];
        device.log = {...silentLog, warn: (...a) => warnings.push(a.join(' '))};
        device.verify(['volume'], {volume: 41});
        await wait(700);
        assert.ok(warnings.some((w) => /no visible effect/.test(w)));

        mock.state.slaves = [{name: 'Kitchen', ip: '10.0.0.7', uuid: 'k'}];
        await device.refresh('group');
        assert.equal(device.get('group_role'), 'master');
        assert.deepEqual(device.get('group_slaves'), [{name: 'Kitchen', ip: '10.0.0.7', uuid: 'k'}]);
        mock.state.slaves = [];
        await device.refresh('group');
        assert.equal(device.get('group_role'), 'standalone');
    });

    test('unreachable device → connected false, recovers', async () => {
        const api = new HttpApi({baseUrl: 'http://127.0.0.1:1', timeout: 300});
        device = new Device({api, upnp: null, log: silentLog});
        const connected = [];
        device.on('connected', (c) => connected.push(c));
        await device.start();
        assert.deepEqual(connected, [false]);
        assert.equal(device.connected, false);
        // point it at the mock and let the poll loop reconnect
        device.api.close();
        device.api = new HttpApi({baseUrl: mock.apiUrl, timeout: 1000});
        await until(() => device.connected, 8000);
        assert.deepEqual(connected, [false, true]);
    });
});

describe('Device scheduling (fake timers)', () => {
    function fakeTimers() {
        const timers = new Map();
        let id = 0;
        return {
            setTimeout: (fn, ms) => {
                id++;
                timers.set(id, {fn, ms});
                return id;
            },
            clearTimeout: (t) => timers.delete(t),
            pending: () => [...timers.values()].map((t) => t.ms),
        };
    }

    function create(extra = {}) {
        const api = {baseUrl: 'x', close() {}};
        const timers = fakeTimers();
        const device = new Device({api, upnp: extra.upnp ?? null, log: silentLog, timers, ...extra});
        device.running = true;
        device.connected = true;
        return {device, timers};
    }

    test('poll delay depends on mode and play state', () => {
        const {device, timers} = create({pollInterval: 1});
        device.state.set('play_state', 'playing');
        device.schedulePoll();
        assert.deepEqual(timers.pending(), [1000]);
        device.state.set('play_state', 'paused');
        device.schedulePoll();
        assert.deepEqual(timers.pending(), [5000]);
        device.mode = 'events';
        device.schedulePoll();
        assert.deepEqual(timers.pending(), [30000]);
        device.connected = false;
        device.failures = 2;
        device.schedulePoll();
        assert.deepEqual(timers.pending(), [10000]);
    });

    test('position interpolation clamps to duration', () => {
        let t = 1000000;
        const {device} = create({now: () => t});
        device.state.set('play_state', 'playing');
        device.state.set('duration', 100);
        device.setAnchor(90);
        t += 5000;
        assert.equal(device.currentPosition(), 95);
        t += 20000;
        assert.equal(device.currentPosition(), 100);
        device.state.set('play_state', 'paused');
        assert.equal(device.currentPosition(), 90);
    });

    test('source change clears the track, first source does not', () => {
        const {device} = create();
        device.applyTrack({
            title: 'T',
            artist: 'A',
            album: 'B',
            albumArt: '',
            quality: '',
            sampleRate: null,
            bitDepth: null,
            bitrate: null,
            originSource: '',
            duration: 10,
            uri: '',
        });
        device.applySource('wifi');
        assert.equal(device.get('title'), 'T');
        device.applySource('bluetooth');
        assert.equal(device.get('title'), '');
        assert.equal(device.get('source'), 'bluetooth');
    });

    test('applyStatusEx maps device info and update state', () => {
        const {device} = create();
        device.applyStatusEx({
            DeviceName: 'Hobbyraum',
            project: 'WiiM_Pro',
            firmware: '4.8.1',
            uuid: 'u',
            MAC: 'aa',
            eth0: '0.0.0.0',
            apcli0: '10.0.0.3',
            RSSI: '-60',
            VersionUpdate: '1',
            NewVer: '4.9.0',
            group: '0',
        });
        assert.equal(device.get('device_name'), 'Hobbyraum');
        assert.equal(device.get('ip'), '10.0.0.3');
        assert.equal(device.get('update_available'), true);
        assert.deepEqual(device.get('firmware_update'), {installed_version: '4.8.1', latest_version: '4.9.0'});
        assert.equal(device.get('group_role'), 'standalone');
        device.applyStatusEx({group: '1', master_ip: '10.0.0.1'});
        assert.equal(device.get('group_role'), 'slave');
        assert.equal(device.get('group_master'), '10.0.0.1');
        assert.ok(device.masterApi, 'master api attached');
    });
});
