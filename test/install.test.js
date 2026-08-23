import {test, describe} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {SHARED_OPTIONS} from 'mqtt-interfaces-core';

import {
    unitFile,
    envFile,
    envVarName,
    instanceName,
    chooseCallbackPort,
    installedCallbackPorts,
    assignCallbackPort,
    CALLBACK_PORT_BASE,
} from '../lib/install.js';

// config.js parses the command line at import time and --address is mandatory
process.env.WIIM2MQTT_ADDRESS = '192.168.1.30';
const {OPTIONS} = await import('../config.js');
delete process.env.WIIM2MQTT_ADDRESS;

function argvOf(values) {
    const argv = {...values};
    Object.defineProperty(argv, '$options', {value: {...OPTIONS, ...SHARED_OPTIONS}});
    return argv;
}

describe('install', () => {
    test('unit is the shared template layout', () => {
        const unit = unitFile('/usr/bin/node /usr/local/lib/node_modules/wiim2mqtt/index.js');
        assert.match(unit, /^Description=wiim2mqtt %i - WiiM to MQTT bridge$/m);
        assert.match(unit, /^Documentation=https:\/\/github\.com\/hobbyquaker\/wiim2mqtt$/m);
        assert.match(unit, /^ExecStart=\/usr\/bin\/node \/usr\/local\/lib\/node_modules\/wiim2mqtt\/index\.js$/m);
        assert.match(unit, /^EnvironmentFile=-\/etc\/mqtt-interfaces\/broker\.env$/m);
        assert.match(unit, /^EnvironmentFile=\/etc\/wiim2mqtt\/%i\.env$/m);
        assert.match(unit, /^Environment=WIIM2MQTT_NAME=%i$/m);
        assert.match(unit, /^SyslogIdentifier=wiim2mqtt@%i$/m);
        assert.match(unit, /^SyslogLevelPrefix=true$/m);
        assert.match(unit, /^StateDirectory=wiim2mqtt\/%i$/m);
        assert.match(unit, /^Restart=always$/m);
        assert.match(unit, /^User=wiim2mqtt$/m);
        assert.match(unit, /^WantedBy=multi-user\.target$/m);
    });

    test('env file carries the set options as WIIM2MQTT_* variables, never the name', () => {
        const out = envFile(
            argvOf({
                name: 'wiim',
                address: '192.168.1.30',
                apiUrl: undefined,
                mqttUrl: 'mqtt://broker',
                mqttUsername: undefined,
                mqttPassword: null,
                jsonPayloads: true,
                haDiscovery: false,
                upnp: true,
                callbackHost: '',
                callbackPort: 49200,
                pollInterval: 1,
                albumArtData: false,
                verbosity: 'info',
            }),
        );
        assert.match(out, /^WIIM2MQTT_ADDRESS=192\.168\.1\.30$/m);
        assert.match(out, /^WIIM2MQTT_MQTT_URL=mqtt:\/\/broker$/m);
        assert.match(out, /^WIIM2MQTT_JSON_PAYLOADS=true$/m);
        assert.match(out, /^WIIM2MQTT_HA_DISCOVERY=false$/m);
        assert.match(out, /^WIIM2MQTT_CALLBACK_PORT=49200$/m);
        assert.match(out, /^WIIM2MQTT_ALBUM_ART_DATA=false$/m);
        assert.doesNotMatch(out, /^WIIM2MQTT_(NAME|API_URL|MQTT_USERNAME|MQTT_PASSWORD|CALLBACK_HOST)=/m);
        assert.match(out, /wiim2mqtt@wiim\.service/);
        assert.match(out, /broker\.env/);
    });

    test('helpers', () => {
        assert.equal(envVarName('mqttUrl', 'WIIM2MQTT'), 'WIIM2MQTT_MQTT_URL');
        assert.equal(envVarName('callbackPort', 'WIIM2MQTT'), 'WIIM2MQTT_CALLBACK_PORT');
        assert.equal(instanceName('wiim-hobbyraum_1.a'), 'wiim-hobbyraum_1.a');
        assert.throws(() => instanceName('living room'), /instance name/);
        assert.throws(() => instanceName('a/b'));
    });
});

describe('callback port per instance', () => {
    test('chooseCallbackPort picks the lowest free port from the base', () => {
        assert.equal(CALLBACK_PORT_BASE, 49200);
        assert.equal(chooseCallbackPort([]), 49200);
        assert.equal(chooseCallbackPort([49200, 49201]), 49202);
        assert.equal(chooseCallbackPort(['49201']), 49200);
    });

    test('ports are read from the other instances env files and kept for an existing one', () => {
        const confDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiim2mqtt-'));
        try {
            assert.deepEqual(installedCallbackPorts(path.join(confDir, 'missing')), []);
            fs.writeFileSync(path.join(confDir, 'living.env'), 'WIIM2MQTT_ADDRESS=a\nWIIM2MQTT_CALLBACK_PORT=49200\n');
            fs.writeFileSync(path.join(confDir, 'kitchen.env'), 'WIIM2MQTT_ADDRESS=b\nWIIM2MQTT_CALLBACK_PORT=49201\n');
            fs.writeFileSync(path.join(confDir, 'old.env.bak'), 'WIIM2MQTT_CALLBACK_PORT=49202\n');
            assert.deepEqual(installedCallbackPorts(confDir).sort(), [49200, 49201]);
            assert.deepEqual(installedCallbackPorts(confDir, 'living'), [49201]);

            const logs = [];
            const log = (l) => logs.push(l);
            // new instance: next free port, argv is updated for envFile()
            const fresh = {callbackPort: 0, upnp: true};
            assert.equal(assignCallbackPort(fresh, {name: 'bath', confDir, log}), 49202);
            assert.equal(fresh.callbackPort, 49202);
            assert.match(logs[0], /49202/);
            // re-install of an existing instance keeps its port
            const again = {callbackPort: 0, upnp: true};
            assert.equal(assignCallbackPort(again, {name: 'kitchen', confDir, log}), 49201);
            // explicit port and --no-upnp are left alone
            assert.equal(assignCallbackPort({callbackPort: 5000, upnp: true}, {name: 'x', confDir}), 5000);
            assert.equal(assignCallbackPort({callbackPort: 0, upnp: false}, {name: 'x', confDir}), 0);
        } finally {
            fs.rmSync(confDir, {recursive: true, force: true});
        }
    });
});
