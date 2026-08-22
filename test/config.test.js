import {test, describe} from 'node:test';
import assert from 'node:assert/strict';

import {parseConfig} from '../config.js';

describe('config', () => {
    test('defaults and derived api url', () => {
        const c = parseConfig(['-a', '192.168.1.30']);
        assert.equal(c.address, '192.168.1.30');
        assert.equal(c.apiUrl, 'https://192.168.1.30');
        assert.equal(c.name, 'wiim');
        assert.equal(c.mqttUrl, 'mqtt://localhost');
        assert.equal(c.upnp, true);
        assert.equal(c.callbackPort, 0);
        assert.equal(c.upnpPort, 49152);
        assert.equal(c.pollInterval, 1);
        assert.equal(c.positionInterval, 1);
        assert.equal(c.haDiscovery, true);
        assert.equal(c.rawSet, false);
        assert.equal(c.albumArtData, false);
    });

    test('api url alone yields the address', () => {
        const c = parseConfig(['--api-url', 'http://10.0.0.4:80']);
        assert.equal(c.address, '10.0.0.4');
        assert.equal(c.apiUrl, 'http://10.0.0.4:80');
    });

    test('aliases and negations', () => {
        const c = parseConfig([
            '-a',
            'x',
            '-u',
            'mqtt://b',
            '-n',
            'hobbyraum',
            '--no-upnp',
            '--no-ha-discovery',
            '--callback-port',
            '49201',
        ]);
        assert.equal(c.mqttUrl, 'mqtt://b');
        assert.equal(c.name, 'hobbyraum');
        assert.equal(c.upnp, false);
        assert.equal(c.haDiscovery, false);
        assert.equal(c.callbackPort, 49201);
    });

    test('env vars', () => {
        process.env.WIIM2MQTT_ADDRESS = '10.1.1.1';
        process.env.WIIM2MQTT_MQTT_URL = 'mqtt://env';
        process.env.WIIM2MQTT_POLL_INTERVAL = '2';
        try {
            const c = parseConfig([]);
            assert.equal(c.address, '10.1.1.1');
            assert.equal(c.mqttUrl, 'mqtt://env');
            assert.equal(c.pollInterval, 2);
            // cli wins over env
            assert.equal(parseConfig(['-u', 'mqtt://cli']).mqttUrl, 'mqtt://cli');
        } finally {
            delete process.env.WIIM2MQTT_ADDRESS;
            delete process.env.WIIM2MQTT_MQTT_URL;
            delete process.env.WIIM2MQTT_POLL_INTERVAL;
        }
    });

    test('validation', () => {
        const silent = (argv) => parseConfig(argv, {exitProcess: false});
        assert.throws(() => silent([]), /address/);
        assert.throws(() => silent(['-a', 'x', '--poll-interval', '0']), /poll-interval/);
        assert.throws(() => silent(['-a', 'x', '--callback-port', '70000']), /callback-port/);
        assert.throws(() => silent(['-a', 'x', '--bogus']), /Unknown argument/);
        assert.equal(silent(['--uninstall', '-n', 'x']).address, undefined);
    });
});
