/**
 * The entry point up to (and excluding) the broker/device connection: --help, --config-schema and
 * option validation all exit inside config.js. No network is touched.
 */
import {test, describe} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import pkg from '../package.json' with {type: 'json'};

const INDEX = new URL('../index.js', import.meta.url).pathname;

function run(args) {
    // strip every adapter / broker variable of the surrounding shell
    const env = Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !k.startsWith('WIIM2MQTT_') && !k.startsWith('MQTT_')),
    );
    const r = spawnSync(process.execPath, [INDEX, ...args], {env, encoding: 'utf8', timeout: 20000});
    return {code: r.status, out: r.stdout, err: r.stderr};
}

describe('cli', () => {
    test('--config-schema prints valid JSON and exits 0', () => {
        const r = run(['--config-schema']);
        assert.equal(r.code, 0, r.err);
        const schema = JSON.parse(r.out);
        assert.equal(schema.title, 'wiim2mqtt');
        assert.equal(schema['x-adapter'].version, pkg.version);
        assert.deepEqual(schema.required, ['address']);
        assert.equal(schema.properties['mqtt-password']['x-secret'], true);
        assert.equal(schema.properties['callback-port']['x-env'], 'WIIM2MQTT_CALLBACK_PORT');
    });

    test('--help lists the adapter and the shared options', () => {
        const r = run(['--help']);
        assert.equal(r.code, 0, r.err);
        for (const option of [
            '--address',
            '--api-url',
            '--callback-host',
            '--callback-port',
            '--album-art-data',
            '--raw-set',
            '--mqtt-url',
            '--json-payloads',
            '--maintenance',
            '--install',
            '--config-schema',
        ]) {
            assert.match(r.out, new RegExp(option.replace(/-/g, '\\-')), option);
        }
        assert.match(r.out, /WIIM2MQTT_MQTT_URL/);
    });

    test('--version', () => {
        const r = run(['--version']);
        assert.equal(r.code, 0);
        assert.equal(r.out.trim(), pkg.version);
    });

    test('validation failures exit 1 with a reason', () => {
        assert.match(run([]).err, /Missing required argument: address/);
        assert.equal(run([]).code, 1);
        assert.match(run(['-a', 'x', '--poll-interval', '0']).err, /poll-interval/);
        assert.match(run(['-a', 'x', '--callback-port', '70000']).err, /callback-port/);
        assert.match(run(['-a', 'x', '--bogus']).err, /Unknown argument/);
        assert.match(run(['-a', 'x', '--verbosity', 'loud']).err, /verbosity/);
    });
});
