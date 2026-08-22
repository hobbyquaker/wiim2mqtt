#!/usr/bin/env node

import os from 'node:os';
import mqttLib from 'mqtt';
import log from './lib/log.js';
import {parseConfig} from './config.js';
import pkg from './package.json' with {type: 'json'};
import {parsePayload, StatusTracker} from './lib/payload.js';
import {commandFor, OPTIONAL_PAYLOAD} from './lib/commands.js';
import {buildDiscovery} from './lib/hadiscovery.js';
import {HttpApi} from './lib/api.js';
import {UpnpClient} from './lib/upnp.js';
import {Device} from './lib/device.js';

const config = parseConfig();

if (config.install || config.uninstall) {
    const {installService, uninstallService} = await import('./lib/install.js');
    const plain = (...args) => console.log(...args);
    try {
        if (config.uninstall) {
            uninstallService(config, plain);
        } else {
            installService(config, plain);
        }
        process.exit(0);
    } catch (err) {
        console.error('error:', err.message);
        process.exit(1);
    }
}

if (config.probe) {
    const api = new HttpApi({baseUrl: config.apiUrl});
    try {
        const raw = await api.statusEx();
        console.log(
            JSON.stringify(
                {
                    name: raw.DeviceName,
                    model: raw.project || raw.hardware,
                    hardware: raw.hardware,
                    firmware: raw.firmware,
                    uuid: raw.uuid,
                    mac: raw.MAC,
                    ip: raw.eth0 && raw.eth0 !== '0.0.0.0' ? raw.eth0 : raw.apcli0,
                    group: raw.group,
                },
                null,
                2,
            ),
        );
        process.exit(0);
    } catch (err) {
        console.error('error:', err.message);
        process.exit(1);
    }
}

const topicPrefix = config.name;
const connectedTopic = topicPrefix + '/connected';

let mqttConnected = false;
let shuttingDown = false;
const startedAt = Date.now();

/** last known friendly values, also produces plain or {val, ts, lc} payloads */
const status = new StatusTracker({json: config.jsonPayloads});

/** items whose change requires a new discovery payload (options / device info) */
const DISCOVERY_TRIGGERS = new Set(['source_list', 'preset_list', 'model', 'firmware', 'uuid', 'mac', 'ip']);
/** internal items that are not published */
const INTERNAL_ITEMS = new Set(['group_role_hint', 'track_source']);
let discoveryDirty = true;

log.setLevel(config.verbosity);

log.info(pkg.name + ' ' + pkg.version + ' starting');
log.info('mqtt trying to connect', config.mqttUrl);

const mqtt = mqttLib.connect(config.mqttUrl, {
    clientId: config.name + '_' + Math.random().toString(16).slice(2, 10),
    username: config.mqttUsername,
    password: config.mqttPassword,
    will: {topic: connectedTopic, payload: '0', retain: true},
});

const api = new HttpApi({baseUrl: config.apiUrl, log});
const upnp = config.upnp
    ? new UpnpClient({
          host: config.address,
          port: config.upnpPort,
          callbackHost: config.callbackHost,
          callbackPort: config.callbackPort,
          log,
      })
    : null;
const device = new Device({
    api,
    upnp,
    pollInterval: config.pollInterval,
    positionInterval: config.positionInterval,
    albumArtData: config.albumArtData,
    log,
});

/*
 * MQTT publishing
 */

function mqttPub(topic, payload, options) {
    if (Buffer.isBuffer(payload)) {
        log.debug('mqtt >', topic, `<${payload.length} bytes>`);
        mqtt.publish(topic, payload, options);
        return;
    }
    if (payload !== null && typeof payload === 'object') {
        payload = JSON.stringify(payload);
    }
    log.debug('mqtt >', topic, payload);
    mqtt.publish(topic, String(payload), options);
}

function publishConnected() {
    if (!mqttConnected) {
        return;
    }
    mqttPub(connectedTopic, device.connected ? '2' : '1', {retain: true});
}

/** Publish a friendly status item; tracks last values for discovery and json payloads. */
function pubStatus(item, value, {retain = true} = {}) {
    if (INTERNAL_ITEMS.has(item)) {
        return;
    }
    if (item === 'album_art_data') {
        if (mqttConnected) {
            mqttPub(`${topicPrefix}/status/${item}`, value || Buffer.alloc(0), {retain: true});
        }
        return;
    }
    const {payload, changed} = status.update(item, value === null ? '' : value);
    if (mqttConnected) {
        mqttPub(`${topicPrefix}/status/${item}`, payload, {retain});
    }
    if (changed && DISCOVERY_TRIGGERS.has(item)) {
        discoveryDirty = true;
        publishDiscoveryIfDirty();
    }
    return changed;
}

/** Re-publish every known status (after an mqtt reconnect). */
function republishStatus() {
    for (const [item, entry] of status.state) {
        if (item === 'position') {
            continue;
        }
        mqttPub(`${topicPrefix}/status/${item}`, config.jsonPayloads ? entry : entry.val, {retain: true});
    }
}

function publishInfo() {
    if (!mqttConnected) {
        return;
    }
    mqttPub(
        `${topicPrefix}/info`,
        {
            name: pkg.name,
            version: pkg.version,
            node: process.version,
            host: os.hostname(),
            pid: process.pid,
            started: new Date(startedAt).toISOString(),
            uptime: Math.round((Date.now() - startedAt) / 1000),
            address: config.address,
            device: {
                name: device.get('device_name'),
                model: device.get('model'),
                firmware: device.get('firmware'),
                uuid: device.get('uuid'),
                mac: device.get('mac'),
                ip: device.get('ip'),
                upnp: device.mode,
            },
        },
        {retain: true},
    );
}

function publishDiscoveryIfDirty() {
    if (!config.haDiscovery || !discoveryDirty || !mqttConnected) {
        return;
    }
    discoveryDirty = false;
    const {topic, payload} = buildDiscovery({
        name: config.name,
        prefix: config.haPrefix,
        get: (item) => status.get(item),
        pkg,
        jsonPayloads: config.jsonPayloads,
        albumArtData: config.albumArtData,
    });
    log.info('mqtt publishing home assistant discovery', topic);
    mqttPub(topic, payload, {retain: true});
}

function clearDiscovery() {
    const {topic} = buildDiscovery({name: config.name, prefix: config.haPrefix, get: () => undefined, pkg});
    mqttPub(topic, '', {retain: true});
}

mqtt.on('connect', () => {
    const reconnect = mqttConnected;
    mqttConnected = true;
    log.info('mqtt connected', config.mqttUrl);
    publishConnected();
    publishInfo();

    for (const topic of [topicPrefix + '/set/#', topicPrefix + '/get/#']) {
        log.info('mqtt subscribe', topic);
        mqtt.subscribe(topic);
    }

    if (config.haDiscovery) {
        discoveryDirty = true;
        publishDiscoveryIfDirty();
    } else {
        clearDiscovery();
    }
    if (reconnect || status.state.size > 0) {
        republishStatus();
    }
});

mqtt.on('close', () => {
    if (mqttConnected) {
        mqttConnected = false;
        log.info('mqtt closed', config.mqttUrl);
    }
});

mqtt.on('error', (err) => {
    log.error('mqtt', err.message || err);
});

mqtt.on('message', (topic, payload) => {
    payload = payload.toString();
    log.debug('mqtt <', topic, payload);

    const [prefix, action, ...parts] = topic.split('/');
    if (prefix !== topicPrefix || !['set', 'get'].includes(action) || parts.length !== 1 || parts[0] === '') {
        log.warn('mqtt ignoring unexpected topic', topic);
        return;
    }
    const item = parts[0];
    const value = parsePayload(payload);

    if (action === 'get') {
        handleGet(item).catch((err) => log.warn('get', item, 'failed:', err.message || err));
        return;
    }
    handleSet(item, value, topic).catch((err) => {
        log.warn('set', item, JSON.stringify(value), 'failed:', err.message || err);
    });
});

const GET_MAP = {
    status: 'status',
    presets: 'presets',
    preset_list: 'presets',
    device: 'device',
    group: 'group',
    group_slaves: 'group',
    metadata: 'metadata',
};

async function handleGet(item) {
    const what = GET_MAP[item];
    if (!what) {
        log.warn('get', item, '- unknown (status, presets, device, group, metadata)');
        return;
    }
    await device.refresh(what);
}

async function handleSet(item, value, topic) {
    if (value === undefined && !OPTIONAL_PAYLOAD.has(item)) {
        log.warn('mqtt ignoring empty payload on', topic);
        return;
    }
    if (item === 'cmd' && !config.rawSet) {
        log.warn('mqtt ignoring', topic, '(raw commands disabled, see --raw-set)');
        return;
    }
    if (!device.connected) {
        log.warn('set', item, '- device unreachable');
        return;
    }

    let command;
    try {
        command = commandFor(item, value, (i) => device.get(i));
    } catch (err) {
        log.warn('set', item, JSON.stringify(value), '-', err.message);
        return;
    }
    if (command.noop) {
        return;
    }

    const before = Object.fromEntries((command.verify || []).map((i) => [i, device.get(i)]));
    const result = await device.command(command.api, {target: command.target});
    log.debug('set', item, '→', command.api, '=', typeof result === 'object' ? JSON.stringify(result) : result);
    if (command.raw) {
        pubStatus('cmd_result', typeof result === 'object' ? JSON.stringify(result) : String(result), {retain: false});
        return;
    }
    if (typeof result === 'string' && !/^ok$/i.test(result) && result !== '') {
        log.warn('set', item, '-', command.api, 'answered', result);
    }
    device.verify(command.verify, before);
}

/*
 * device → mqtt
 */

device.on('connected', (connected) => {
    publishConnected();
    publishInfo();
    if (!connected) {
        pubStatus('play_state', 'stopped');
    }
});

device.on('change', (item, value, {retain = true} = {}) => {
    pubStatus(item, value, {retain});
});

device.on('upnp', () => publishInfo());

const infoTimer = setInterval(publishInfo, 60000);

device.start().catch((err) => {
    log.error('device start failed:', err.message || err);
});

/*
 * shutdown
 */

function shutdown(signal) {
    if (shuttingDown) {
        return;
    }
    shuttingDown = true;
    log.info('received', signal, '- shutting down');
    clearInterval(infoTimer);

    const exit = () => process.exit(0);
    const timer = setTimeout(exit, 3000);

    device
        .stop()
        .catch(() => {})
        .then(() => {
            if (mqttConnected) {
                mqtt.publish(connectedTopic, '0', {retain: true}, () => {
                    mqtt.end(false, {}, () => {
                        clearTimeout(timer);
                        exit();
                    });
                });
            } else {
                mqtt.end(true, {}, () => {
                    clearTimeout(timer);
                    exit();
                });
            }
        });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
