import {test, describe} from 'node:test';
import assert from 'node:assert/strict';
import {configSchema} from 'mqtt-interfaces-core';
import pkg from '../package.json' with {type: 'json'};

// config.js parses the command line at import time and --address is mandatory
process.env.WIIM2MQTT_ADDRESS = '192.168.1.30';
const {OPTIONS, parse, check, apiUrlOf} = await import('../config.js');
delete process.env.WIIM2MQTT_ADDRESS;

/** Parse an explicit argv against an explicit environment (no leakage from the shell). */
function parseWith(argv, env = {}) {
    return parse({argv, env});
}

describe('config', () => {
    test('defaults', () => {
        const c = parseWith(['-a', '192.168.1.30']);
        assert.equal(c.address, '192.168.1.30');
        assert.equal(c.apiUrl, undefined);
        assert.equal(apiUrlOf(c), 'https://192.168.1.30');
        assert.equal(c.name, 'wiim');
        assert.equal(c.mqttUrl, 'mqtt://localhost');
        assert.equal(c.upnp, true);
        assert.equal(c.upnpPort, 49152);
        assert.equal(c.callbackPort, 0);
        assert.equal(c.pollInterval, 1);
        assert.equal(c.positionInterval, 1);
        assert.equal(c.albumArtData, false);
        assert.equal(c.rawSet, false);
        // shared defaults from the core
        assert.equal(c.jsonPayloads, true);
        assert.equal(c.haDiscovery, true);
        assert.equal(c.haPrefix, 'homeassistant');
        assert.equal(c.maintenance, true);
        assert.equal(c.verbosity, 'info');
        assert.equal(c.$envPrefix, 'WIIM2MQTT');
    });

    test('api url overrides the derived one', () => {
        const c = parseWith(['-a', '10.0.0.4', '--api-url', 'http://10.0.0.4:80']);
        assert.equal(apiUrlOf(c), 'http://10.0.0.4:80');
    });

    test('aliases and negations', () => {
        const c = parseWith([
            '-a',
            'x',
            '-u',
            'mqtt://b',
            '-n',
            'hobbyraum',
            '--no-upnp',
            '--no-ha-discovery',
            '--no-json-payloads',
            '--callback-port',
            '49201',
        ]);
        assert.equal(c.mqttUrl, 'mqtt://b');
        assert.equal(c.name, 'hobbyraum');
        assert.equal(c.upnp, false);
        assert.equal(c.haDiscovery, false);
        assert.equal(c.jsonPayloads, false);
        assert.equal(c.callbackPort, 49201);
    });

    test('env vars, typed; cli wins', () => {
        const env = {
            WIIM2MQTT_ADDRESS: '10.1.1.1',
            WIIM2MQTT_MQTT_URL: 'mqtt://env',
            WIIM2MQTT_POLL_INTERVAL: '2',
            WIIM2MQTT_ALBUM_ART_DATA: 'true',
        };
        const c = parseWith([], {...env});
        assert.equal(c.address, '10.1.1.1');
        assert.equal(c.mqttUrl, 'mqtt://env');
        assert.equal(c.pollInterval, 2);
        assert.equal(c.albumArtData, true);
        assert.equal(parseWith(['-u', 'mqtt://cli'], {...env}).mqttUrl, 'mqtt://cli');
    });

    test('unprefixed MQTT_* variables are the fallback (shared broker.env)', () => {
        const c = parseWith([], {WIIM2MQTT_ADDRESS: 'x', MQTT_URL: 'mqtt://shared', MQTT_USERNAME: 'u'});
        assert.equal(c.mqttUrl, 'mqtt://shared');
        assert.equal(c.mqttUsername, 'u');
        const own = parseWith([], {
            WIIM2MQTT_ADDRESS: 'x',
            MQTT_URL: 'mqtt://shared',
            WIIM2MQTT_MQTT_URL: 'mqtt://own',
        });
        assert.equal(own.mqttUrl, 'mqtt://own');
    });

    test('--uninstall needs only the name', () => {
        assert.equal(parseWith(['--uninstall', '-n', 'x']).address, undefined);
    });

    test('check() guards the value ranges', () => {
        const ok = {pollInterval: 1, callbackPort: 0, upnpPort: 49152};
        assert.equal(check(ok), true);
        assert.throws(() => check({...ok, pollInterval: 0}), /poll-interval/);
        assert.throws(() => check({...ok, pollInterval: NaN}), /poll-interval/);
        assert.throws(() => check({...ok, callbackPort: 70000}), /callback-port/);
        assert.throws(() => check({...ok, callbackPort: 1.5}), /callback-port/);
        assert.throws(() => check({...ok, upnpPort: 0}), /upnp-port/);
    });
});

describe('config schema', () => {
    const schema = configSchema({pkg, envPrefix: 'WIIM2MQTT', options: OPTIONS, defaults: {name: 'wiim'}});

    test('one property per option, address required, meta options excluded', () => {
        assert.equal(schema.title, 'wiim2mqtt');
        assert.deepEqual(schema.required, ['address']);
        for (const key of Object.keys(OPTIONS)) {
            assert.ok(schema.properties[key], key);
            assert.equal(schema.properties[key]['x-env'], 'WIIM2MQTT_' + key.replace(/-/g, '_').toUpperCase());
        }
        assert.equal(schema.properties['callback-port'].type, 'number');
        assert.equal(schema.properties['callback-port'].default, 0);
        assert.equal(schema.properties.name.default, 'wiim');
        assert.deepEqual(schema.properties.verbosity.enum, ['error', 'warn', 'info', 'debug']);
        for (const meta of ['install', 'uninstall', 'config-schema', 'help', 'version']) {
            assert.equal(schema.properties[meta], undefined, meta);
        }
    });

    test('secrets are marked, no files are declared', () => {
        assert.equal(schema.properties['mqtt-password']['x-secret'], true);
        assert.ok(!Object.values(schema.properties).some((p) => p['x-file']));
    });

    test('adapter metadata', () => {
        assert.equal(schema['x-adapter'].name, 'wiim2mqtt');
        assert.equal(schema['x-adapter'].envPrefix, 'WIIM2MQTT');
        assert.deepEqual(schema['x-adapter'].mqttInterfaces, pkg.mqttInterfaces);
        assert.equal(pkg.mqttInterfaces.spec, '2.0');
        assert.deepEqual(pkg.mqttInterfaces.needs, ['network-host']);
    });
});
