/**
 * --install / --uninstall: run wiim2mqtt as a systemd template service, one instance per device.
 *
 *   wiim2mqtt@<name>.service      instance = --name (= mqtt topic prefix)
 *   /etc/wiim2mqtt/<name>.env     per-instance config (WIIM2MQTT_* variables)
 *   system user wiim2mqtt         shared by all instances
 *
 * Mirrors lgtv2mqtt's lib/install.js; keep the two in sync.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';

export const SERVICE = 'wiim2mqtt';
const UNIT_PATH = `/etc/systemd/system/${SERVICE}@.service`;
const CONF_DIR = `/etc/${SERVICE}`;
const STATE_DIR = `/var/lib/${SERVICE}`;
/** first callback port handed out by --install when --callback-port is not given */
export const CALLBACK_PORT_BASE = 49200;

// options that are written to the env file (everything except --name, which is the instance)
const ENV_OPTIONS = [
    'address',
    'apiUrl',
    'mqttUrl',
    'mqttUsername',
    'mqttPassword',
    'jsonPayloads',
    'haDiscovery',
    'haPrefix',
    'rawSet',
    'upnp',
    'upnpPort',
    'callbackHost',
    'callbackPort',
    'pollInterval',
    'positionInterval',
    'albumArtData',
    'verbosity',
];

function run(cmd, args) {
    return execFileSync(cmd, args, {stdio: ['ignore', 'pipe', 'inherit']})
        .toString()
        .trim();
}

export function envVarName(option) {
    return 'WIIM2MQTT_' + option.replace(/[A-Z]/g, (c) => '_' + c).toUpperCase();
}

export function instanceName(name) {
    if (!/^[A-Za-z0-9_.-]+$/.test(name)) {
        throw new Error(`--name "${name}" cannot be used as systemd instance name (allowed: letters, digits, _ . -)`);
    }
    return name;
}

function envPath(name) {
    return path.join(CONF_DIR, `${name}.env`);
}

function unitName(name) {
    return `${SERVICE}@${name}.service`;
}

export function unitFile(execStart) {
    return `[Unit]
Description=wiim2mqtt %i - WiiM to MQTT bridge
Documentation=https://github.com/hobbyquaker/wiim2mqtt
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=${CONF_DIR}/%i.env
Environment=WIIM2MQTT_NAME=%i
ExecStart=${execStart}
Restart=on-failure
RestartSec=10
SyslogIdentifier=${SERVICE}@%i
SyslogLevelPrefix=true
User=${SERVICE}
Group=${SERVICE}
StateDirectory=${SERVICE}/%i
NoNewPrivileges=true
ProtectSystem=full
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
`;
}

/**
 * Pick a deterministic callback port for a new instance: the lowest port >= CALLBACK_PORT_BASE
 * not used by another installed instance's env file.
 */
export function chooseCallbackPort(usedPorts, base = CALLBACK_PORT_BASE) {
    const used = new Set(usedPorts.map(Number));
    let port = base;
    while (used.has(port)) {
        port++;
    }
    return port;
}

/** Build the env file content from the parsed CLI options. */
export function envFile(argv) {
    const lines = [
        `# wiim2mqtt instance "${argv.name}" - read by ${unitName(argv.name)}.`,
        `# Edit and run: systemctl restart ${unitName(argv.name)}`,
    ];
    for (const option of ENV_OPTIONS) {
        const value = argv[option];
        if (value === undefined || value === null || value === '') {
            continue;
        }
        if (option === 'callbackPort' && Number(value) === 0) {
            continue;
        }
        lines.push(`${envVarName(option)}=${String(value).replace(/\n/g, ' ')}`);
    }
    return lines.join('\n') + '\n';
}

function installedInstances() {
    if (!fs.existsSync(CONF_DIR)) {
        return [];
    }
    return fs
        .readdirSync(CONF_DIR)
        .filter((f) => f.endsWith('.env'))
        .map((f) => f.slice(0, -4));
}

function installedCallbackPorts(except) {
    const ports = [];
    for (const instance of installedInstances()) {
        if (instance === except) {
            continue;
        }
        const match = fs.readFileSync(envPath(instance), 'utf8').match(/^WIIM2MQTT_CALLBACK_PORT=(\d+)$/m);
        if (match) {
            ports.push(Number(match[1]));
        }
    }
    return ports;
}

function requireRoot(option) {
    if (os.platform() !== 'linux') {
        throw new Error(`${option} is only supported on Linux with systemd`);
    }
    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
        throw new Error(`${option} must run as root, e.g. sudo wiim2mqtt ${option} --name <name> ...`);
    }
    if (!fs.existsSync('/run/systemd/system')) {
        throw new Error('systemd is not running on this system');
    }
}

/**
 * Install the instance `argv.name` as systemd service using the other CLI options as its
 * configuration, then enable and start it. Must run as root.
 */
export function installService(argv, log) {
    requireRoot('--install');
    const name = instanceName(argv.name);
    const execStart = `${process.execPath} ${fs.realpathSync(process.argv[1])}`;

    // shared system user
    try {
        run('id', ['-u', SERVICE]);
    } catch {
        log(`creating system user ${SERVICE}`);
        run('useradd', [
            '--system',
            '--no-create-home',
            '--home-dir',
            STATE_DIR,
            '--shell',
            '/usr/sbin/nologin',
            SERVICE,
        ]);
    }

    // config
    fs.mkdirSync(CONF_DIR, {recursive: true, mode: 0o750});
    const conf = envPath(name);
    if (!argv.callbackPort && argv.upnp !== false) {
        // a fixed port per instance keeps firewall rules stable (and the docs honest)
        let port;
        if (fs.existsSync(conf)) {
            const match = fs.readFileSync(conf, 'utf8').match(/^WIIM2MQTT_CALLBACK_PORT=(\d+)$/m);
            port = match && Number(match[1]);
        }
        argv = {...argv, callbackPort: port || chooseCallbackPort(installedCallbackPorts(name))};
        log(`upnp event listener port: ${argv.callbackPort} (WIIM2MQTT_CALLBACK_PORT)`);
    }
    if (fs.existsSync(conf)) {
        fs.copyFileSync(conf, conf + '.bak');
        log(`existing ${conf} backed up to ${conf}.bak`);
    }
    fs.writeFileSync(conf, envFile(argv), {mode: 0o640});
    run('chown', ['-R', `root:${SERVICE}`, CONF_DIR]);
    log(`wrote ${conf}`);

    // template unit (shared by all instances, rewritten so ExecStart follows node/package updates)
    fs.writeFileSync(UNIT_PATH, unitFile(execStart), {mode: 0o644});
    log(`wrote ${UNIT_PATH} (ExecStart=${execStart})`);

    run('systemctl', ['daemon-reload']);
    run('systemctl', ['enable', '--now', unitName(name)]);
    const others = installedInstances().filter((i) => i !== name);
    if (others.length > 0) {
        log(`other instances: ${others.map(unitName).join(', ')}`);
    }
    log(`${unitName(name)} enabled and started. logs: journalctl -u ${unitName(name)} -f`);
}

/** Stop, disable and remove the instance `argv.name`; remove the template when it was the last one. */
export function uninstallService(argv, log) {
    requireRoot('--uninstall');
    const name = instanceName(argv.name);
    const unit = unitName(name);

    try {
        run('systemctl', ['disable', '--now', unit]);
    } catch {
        // not installed
    }
    const conf = envPath(name);
    if (fs.existsSync(conf)) {
        fs.rmSync(conf);
        log(`removed ${conf}`);
    }
    const remaining = installedInstances();
    if (remaining.length === 0 && fs.existsSync(UNIT_PATH)) {
        fs.rmSync(UNIT_PATH);
        log(`removed ${UNIT_PATH} (no instances left)`);
    }
    run('systemctl', ['daemon-reload']);
    log(`${unit} removed.`);
    if (remaining.length > 0) {
        log(`remaining instances: ${remaining.map(unitName).join(', ')}`);
    }
}
