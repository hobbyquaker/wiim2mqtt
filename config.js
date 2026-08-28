/**
 * Adapter options on top of the core's parseConfig(): the shared MQTT / name / discovery /
 * maintenance options, WIIM2MQTT_* environment variables and --config-schema come from
 * mqtt-interfaces-core; only the WiiM-specific options are defined here.
 */

import {parseConfig} from 'mqtt-interfaces-core';
import pkg from './package.json' with {type: 'json'};
import {discoveryHint} from './lib/discovery.js';

export const OPTIONS = {
    address: {
        alias: 'a',
        type: 'string',
        describe: 'ip or hostname of the wiim, or "auto" to find it on the network (see --discover)',
        demandOption: true,
        discover: true,
    },
    'api-url': {
        type: 'string',
        describe:
            'base url of the http api (default https://<address>; e.g. http://<address> for other linkplay devices)',
    },
    upnp: {
        type: 'boolean',
        describe: 'subscribe to upnp events (use --no-upnp for polling only, no listener)',
        default: true,
    },
    'upnp-port': {
        type: 'number',
        describe: 'port of the upnp description/control/event interface on the device',
        default: 49152,
    },
    'callback-host': {
        type: 'string',
        describe:
            'address the wiim uses to reach the upnp event listener (docker/wsl/multi-homed hosts; default: auto)',
    },
    'callback-port': {
        type: 'number',
        describe: 'fixed port of the upnp event listener (0 = random free port; --install assigns one per instance)',
        default: 0,
    },
    'poll-interval': {
        type: 'number',
        describe: 'seconds between http status polls while playing when upnp events are unavailable',
        default: 1,
    },
    'position-interval': {
        type: 'number',
        describe: 'seconds between status/position updates while playing (0 = off)',
        default: 1,
    },
    'album-art-data': {
        type: 'boolean',
        describe: 'also publish the cover image bytes on <name>/status/album_art_data',
        default: false,
    },
    'raw-set': {
        type: 'boolean',
        describe: 'accept raw http api commands on <name>/set/cmd (unrestricted remote api!)',
        default: false,
    },
};

/** yargs .check(): value ranges the option types cannot express. */
export function check(argv) {
    if (!(argv.pollInterval >= 0.2)) {
        throw new Error('--poll-interval must be >= 0.2 seconds');
    }
    if (!Number.isInteger(argv.callbackPort) || argv.callbackPort < 0 || argv.callbackPort > 65535) {
        throw new Error('--callback-port must be 0..65535');
    }
    if (!Number.isInteger(argv.upnpPort) || argv.upnpPort < 1 || argv.upnpPort > 65535) {
        throw new Error('--upnp-port must be 1..65535');
    }
    return true;
}

/** Base url of the http api: --api-url when given, otherwise https://<address>. */
export function apiUrlOf(config) {
    return config.apiUrl || `https://${config.address}`;
}

/** Parse the command line + environment; `overrides` (argv, env, exit, print) are for tests. */
export function parse(overrides = {}) {
    return parseConfig({
        pkg,
        options: OPTIONS,
        defaults: {name: 'wiim'},
        discovery: discoveryHint(),
        check,
        examples: [
            ['$0 --discover', 'find wiim devices on the network and exit'],
            ['$0 -a 192.168.1.30 -u mqtt://broker', 'run in the foreground'],
            [
                'sudo $0 --install -n wiim-living -a 192.168.1.30 -u mqtt://broker',
                'install as service wiim2mqtt@wiim-living',
            ],
        ],
        ...overrides,
    });
}

export default parse();
