/**
 * --install / --uninstall: systemd template service wiim2mqtt@<name>, one instance per device
 * (mqtt-interfaces-core installer): /etc/wiim2mqtt/<name>.env, /var/lib/wiim2mqtt/<name>/,
 * system user wiim2mqtt, optional shared /etc/mqtt-interfaces/broker.env.
 *
 * wiim2mqtt-specific: when --callback-port is not given, --install hands out a deterministic
 * upnp event listener port per instance (49200, 49201, ...) so firewall rules stay stable (W-9).
 */

import fs from 'node:fs';
import path from 'node:path';
import {createInstaller} from 'mqtt-interfaces-core';

export const SERVICE = 'wiim2mqtt';
export const ENV_PREFIX = 'WIIM2MQTT';
export const CONF_DIR = `/etc/${SERVICE}`;
/** first callback port handed out by --install when --callback-port is not given */
export const CALLBACK_PORT_BASE = 49200;

const PORT_LINE = /^WIIM2MQTT_CALLBACK_PORT=(\d+)$/m;

/** Lowest port >= base that no other installed instance uses. */
export function chooseCallbackPort(usedPorts, base = CALLBACK_PORT_BASE) {
    const used = new Set(usedPorts.map(Number));
    let port = base;
    while (used.has(port)) {
        port++;
    }
    return port;
}

function portFromEnvFile(file) {
    if (!fs.existsSync(file)) {
        return undefined;
    }
    const match = fs.readFileSync(file, 'utf8').match(PORT_LINE);
    return match ? Number(match[1]) : undefined;
}

/** Callback ports of the installed instances in `confDir` (env files), except `except`. */
export function installedCallbackPorts(confDir, except) {
    if (!fs.existsSync(confDir)) {
        return [];
    }
    const ports = [];
    for (const file of fs.readdirSync(confDir)) {
        if (!file.endsWith('.env') || file.slice(0, -4) === except) {
            continue;
        }
        const port = portFromEnvFile(path.join(confDir, file));
        if (port) {
            ports.push(port);
        }
    }
    return ports;
}

/**
 * Give the instance a fixed callback port unless one was passed or upnp is off: the port it
 * already has in its env file, otherwise the next free one. Mutates argv (read by envFile()).
 */
export function assignCallbackPort(argv, {name, confDir = CONF_DIR, log = () => {}}) {
    if (argv.callbackPort || argv.upnp === false) {
        return argv.callbackPort;
    }
    const port =
        portFromEnvFile(path.join(confDir, `${name}.env`)) || chooseCallbackPort(installedCallbackPorts(confDir, name));
    argv.callbackPort = port;
    log(`upnp event listener port: ${port} (${ENV_PREFIX}_CALLBACK_PORT)`);
    return port;
}

const installer = createInstaller({
    service: SERVICE,
    envPrefix: ENV_PREFIX,
    description: `${SERVICE} %i - WiiM to MQTT bridge`,
    documentation: 'https://github.com/hobbyquaker/wiim2mqtt',
    beforeStart: ({name, argv, log}) => assignCallbackPort(argv, {name, log}),
});

export const {unitFile, envFile, installService, uninstallService, handle} = installer;
export {envVarName, instanceName} from 'mqtt-interfaces-core';
