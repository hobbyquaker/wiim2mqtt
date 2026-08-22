import yargs from 'yargs';
import {hideBin} from 'yargs/helpers';
import pkg from './package.json' with {type: 'json'};

/** Build the CLI parser; exported for tests. Every option is also read from WIIM2MQTT_* env vars. */
export function buildParser(argv = hideBin(process.argv)) {
    return yargs(argv)
        .scriptName('wiim2mqtt')
        .usage('Usage: $0 [options]')
        .env('WIIM2MQTT')
        .option('address', {
            alias: 'a',
            type: 'string',
            describe: 'ip or hostname of the wiim',
        })
        .option('api-url', {
            type: 'string',
            describe:
                'base url of the http api (default https://<address>; e.g. http://<ip> for other linkplay devices)',
        })
        .option('upnp-port', {
            type: 'number',
            describe: 'port of the upnp description/control/event interface on the device',
            default: 49152,
        })
        .option('mqtt-url', {
            alias: ['u', 'url'],
            type: 'string',
            describe: 'mqtt broker url. See https://github.com/mqttjs/MQTT.js#connect-using-a-url',
            default: 'mqtt://localhost',
        })
        .option('mqtt-username', {
            type: 'string',
            describe: 'mqtt broker username',
        })
        .option('mqtt-password', {
            type: 'string',
            describe: 'mqtt broker password',
        })
        .option('name', {
            alias: 'n',
            type: 'string',
            describe: 'instance name. used as mqtt client id and as prefix for topics',
            default: 'wiim',
        })
        .option('json-payloads', {
            type: 'boolean',
            describe: 'publish status as JSON {"val": ..., "ts": ..., "lc": ...} instead of plain values',
            default: false,
        })
        .option('ha-discovery', {
            type: 'boolean',
            describe: 'publish Home Assistant MQTT discovery (use --no-ha-discovery to disable and clear)',
            default: true,
        })
        .option('ha-prefix', {
            type: 'string',
            describe: 'Home Assistant discovery prefix',
            default: 'homeassistant',
        })
        .option('raw-set', {
            type: 'boolean',
            describe: 'accept raw http api commands on <name>/set/cmd (unrestricted remote api!)',
            default: false,
        })
        .option('upnp', {
            type: 'boolean',
            describe: 'subscribe to upnp events (use --no-upnp for polling only, no listener)',
            default: true,
        })
        .option('callback-host', {
            type: 'string',
            describe:
                'address the wiim uses to reach the upnp event listener (docker/wsl/multi-homed hosts). Default: auto',
        })
        .option('callback-port', {
            type: 'number',
            describe: 'fixed port of the upnp event listener. Default: random free port',
            default: 0,
        })
        .option('poll-interval', {
            type: 'number',
            describe: 'seconds between http status polls while playing when upnp events are unavailable',
            default: 1,
        })
        .option('position-interval', {
            type: 'number',
            describe: 'seconds between status/position updates while playing (0 = off)',
            default: 1,
        })
        .option('album-art-data', {
            type: 'boolean',
            describe: 'also publish the cover image bytes on status/album_art_data',
            default: false,
        })
        .option('verbosity', {
            alias: 'v',
            type: 'string',
            describe: 'log level',
            choices: ['error', 'warn', 'info', 'debug'],
            default: 'info',
        })
        .option('install', {
            type: 'boolean',
            describe:
                'install as systemd service wiim2mqtt@<name> using the other options as its config, enable and start it. needs root',
        })
        .option('uninstall', {
            type: 'boolean',
            describe: 'stop, disable and remove the systemd service wiim2mqtt@<name>. needs root',
        })
        .option('probe', {
            type: 'boolean',
            describe: 'print name, model, firmware, uuid and mac of the device as json and exit',
        })
        .check((argv) => {
            if (!argv.address && !argv.apiUrl && !argv.uninstall) {
                throw new Error('Missing required argument: address');
            }
            if (argv.pollInterval < 0.2) {
                throw new Error('--poll-interval must be >= 0.2 seconds');
            }
            if (argv.callbackPort < 0 || argv.callbackPort > 65535) {
                throw new Error('--callback-port must be 0..65535');
            }
            return true;
        })
        .example('$0 -a 192.168.1.30 -u mqtt://broker', 'run in the foreground')
        .example(
            'sudo $0 --install -n wiim-living -a 192.168.1.30 -u mqtt://broker',
            'install as service wiim2mqtt@wiim-living',
        )
        .epilog(
            'Every option can also be set via environment variable, e.g. WIIM2MQTT_ADDRESS, WIIM2MQTT_MQTT_URL, WIIM2MQTT_NAME.\n' +
                pkg.homepage,
        )
        .version(pkg.version)
        .help('help')
        .alias('h', 'help')
        .strict();
}

/** Parse argv (default: the process arguments) and derive apiUrl/address from each other. */
export function parseConfig(argv, {exitProcess = true} = {}) {
    const config = buildParser(argv).exitProcess(exitProcess).parse();
    if (!config.apiUrl && config.address) {
        config.apiUrl = `https://${config.address}`;
    }
    if (!config.address && config.apiUrl) {
        config.address = new URL(config.apiUrl).hostname;
    }
    return config;
}
