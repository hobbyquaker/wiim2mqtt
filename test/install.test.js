import {test, describe} from 'node:test';
import assert from 'node:assert/strict';

import {unitFile, envFile, envVarName, instanceName, chooseCallbackPort} from '../lib/install.js';

describe('envFile', () => {
    test('writes only set options as WIIM2MQTT_* variables, never the name', () => {
        const out = envFile({
            name: 'wiim',
            address: '192.168.1.30',
            apiUrl: 'https://192.168.1.30',
            mqttUrl: 'mqtt://broker',
            mqttUsername: undefined,
            mqttPassword: null,
            jsonPayloads: true,
            haDiscovery: false,
            haPrefix: 'homeassistant',
            rawSet: false,
            upnp: true,
            callbackHost: '',
            callbackPort: 49200,
            pollInterval: 1,
            positionInterval: 1,
            albumArtData: false,
            verbosity: 'info',
        });
        assert.match(out, /^WIIM2MQTT_ADDRESS=192\.168\.1\.30$/m);
        assert.match(out, /^WIIM2MQTT_MQTT_URL=mqtt:\/\/broker$/m);
        assert.match(out, /^WIIM2MQTT_JSON_PAYLOADS=true$/m);
        assert.match(out, /^WIIM2MQTT_HA_DISCOVERY=false$/m);
        assert.match(out, /^WIIM2MQTT_CALLBACK_PORT=49200$/m);
        assert.doesNotMatch(out, /WIIM2MQTT_NAME|MQTT_USERNAME|MQTT_PASSWORD|CALLBACK_HOST/);
        assert.match(out, /wiim2mqtt@wiim\.service/);
    });

    test('a zero callback port is omitted', () => {
        assert.doesNotMatch(envFile({name: 'x', address: 'a', callbackPort: 0}), /CALLBACK_PORT/);
    });
});

describe('unitFile', () => {
    test('is a template unit with per-instance env file and name', () => {
        const unit = unitFile('/usr/bin/node /usr/local/lib/node_modules/wiim2mqtt/index.js');
        assert.match(unit, /^ExecStart=\/usr\/bin\/node \/usr\/local\/lib\/node_modules\/wiim2mqtt\/index\.js$/m);
        assert.match(unit, /^EnvironmentFile=\/etc\/wiim2mqtt\/%i\.env$/m);
        assert.match(unit, /^Environment=WIIM2MQTT_NAME=%i$/m);
        assert.match(unit, /^User=wiim2mqtt$/m);
        assert.match(unit, /^SyslogIdentifier=wiim2mqtt@%i$/m);
        assert.match(unit, /^SyslogLevelPrefix=true$/m);
        assert.match(unit, /^WantedBy=multi-user\.target$/m);
        assert.doesNotMatch(unit, /KEY_DIR/);
    });
});

describe('helpers', () => {
    test('envVarName maps camelCase options', () => {
        assert.equal(envVarName('address'), 'WIIM2MQTT_ADDRESS');
        assert.equal(envVarName('mqttUrl'), 'WIIM2MQTT_MQTT_URL');
        assert.equal(envVarName('callbackPort'), 'WIIM2MQTT_CALLBACK_PORT');
    });

    test('instanceName rejects names systemd or the topic scheme cannot take', () => {
        assert.equal(instanceName('wiim'), 'wiim');
        assert.equal(instanceName('wiim-hobbyraum_1.a'), 'wiim-hobbyraum_1.a');
        assert.throws(() => instanceName('living room'));
        assert.throws(() => instanceName('a/b'));
        assert.throws(() => instanceName(''));
    });

    test('chooseCallbackPort picks the lowest free port from the base', () => {
        assert.equal(chooseCallbackPort([]), 49200);
        assert.equal(chooseCallbackPort([49200, 49201]), 49202);
        assert.equal(chooseCallbackPort(['49201']), 49200);
    });
});
