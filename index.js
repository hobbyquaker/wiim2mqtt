#!/usr/bin/env node

import {createAdapter, createLogger, runDiscovery, autoAddress} from 'mqtt-interfaces-core';
import config, {apiUrlOf} from './config.js';
import pkg from './package.json' with {type: 'json'};
import {handle as handleInstall} from './lib/install.js';
import {commandFor, refreshTarget, OPTIONAL_PAYLOAD} from './lib/commands.js';
import {discoveryModel} from './lib/hadiscovery.js';
import {HttpApi} from './lib/api.js';
import {UpnpClient} from './lib/upnp.js';
import {Device} from './lib/device.js';
import {discoveryHint} from './lib/discovery.js';

/*
 * finding the device (core B-2): --discover prints every UPnP renderer whose description says
 * LinkPlay, --address auto uses it when exactly one does — its dns name if it has one. Before
 * the installer on purpose: `--install -a auto` persists what was found rather than scanning on
 * every service start. The adapter does not exist yet, so discovery gets its own logger.
 */
if (config.discover || config.address === 'auto') {
    const discoveryLog = createLogger({envPrefix: config.$envPrefix || 'WIIM2MQTT', level: config.verbosity});
    const hint = discoveryHint();
    if (config.discover) {
        await runDiscovery({hint, config, log: discoveryLog}); // prints and exits
    }
    try {
        config.address = await autoAddress(hint, {config, log: discoveryLog});
    } catch (err) {
        // none, or several wiims in the house: bridging the wrong one is worse than not starting
        discoveryLog.error('--address auto:', err.message);
        process.exit(1);
    }
}

handleInstall(config); // --install / --uninstall never reach the rest

const apiUrl = apiUrlOf(config);

/** device items mirrored into <name>/info */
const INFO_ITEMS = new Set(['device_name', 'model', 'firmware', 'uuid', 'mac', 'ip']);
/** internal items of the Device that are not published */
const INTERNAL_ITEMS = new Set(['group_role_hint', 'track_source']);

let device = null;
/** last cover image (raw bytes: published outside the {val, ts, lc} convention, re-sent after a reconnect) */
let albumArt = null;
let infoTimer = null;

const adapter = createAdapter({
    pkg,
    config,
    deviceLabel: 'wiim',
    info: () => ({
        address: config.address,
        api: apiUrl,
        device: {
            name: device && device.get('device_name'),
            model: device && device.get('model'),
            firmware: device && device.get('firmware'),
            uuid: device && device.get('uuid'),
            mac: device && device.get('mac'),
            ip: device && device.get('ip'),
            upnp: device ? device.mode : undefined,
        },
    }),
    discovery: ({get}) =>
        discoveryModel({name: config.name, get, jsonPayloads: config.jsonPayloads, albumArtData: config.albumArtData}),
    // items whose change requires a new discovery payload (options / device info)
    discoveryTriggers: ['source_list', 'preset_list', 'model', 'firmware', 'uuid', 'mac', 'ip'],
    onSet: handleSet,
    onMqttConnect: () => publishAlbumArt(),
    onShutdown: () => {
        clearTimeout(infoTimer);
        return device && device.stop();
    },
});
const {log, pubStatus, setDeviceConnected, publishInfo} = adapter;

/*
 * device → mqtt
 */

/** <name>/info carries device facts that arrive item by item: coalesce the re-publishes. */
function scheduleInfo() {
    if (infoTimer) {
        return;
    }
    infoTimer = setTimeout(() => {
        infoTimer = null;
        publishInfo();
    }, 500);
    infoTimer.unref();
}

/** The cover bytes go out as they are (retained, empty payload clears them). */
function publishAlbumArt() {
    if (!config.albumArtData || !adapter.mqttConnected) {
        return;
    }
    const payload = albumArt || Buffer.alloc(0);
    const topic = adapter.topic('status', 'album_art_data');
    log.debug('mqtt >', topic, `<${payload.length} bytes>`);
    adapter.mqtt.publish(topic, payload, {retain: true});
}

const api = new HttpApi({baseUrl: apiUrl, log});
const upnp = config.upnp
    ? new UpnpClient({
          host: config.address,
          port: config.upnpPort,
          callbackHost: config.callbackHost,
          callbackPort: config.callbackPort,
          log,
      })
    : null;
device = new Device({
    api,
    upnp,
    pollInterval: config.pollInterval,
    positionInterval: config.positionInterval,
    albumArtData: config.albumArtData,
    log,
});

device.on('connected', (connected) => {
    setDeviceConnected(connected);
    scheduleInfo();
    if (!connected) {
        pubStatus('play_state', 'stopped');
    }
});

device.on('change', (item, value, {retain = true} = {}) => {
    if (INTERNAL_ITEMS.has(item)) {
        return;
    }
    if (item === 'album_art_data') {
        albumArt = value || null;
        publishAlbumArt();
        return;
    }
    pubStatus(item, value === null ? '' : value, {retain});
    if (INFO_ITEMS.has(item)) {
        scheduleInfo();
    }
});

device.on('upnp', () => scheduleInfo());

/*
 * set handling: <name>/set/<item>
 */

async function handleSet(parts, value, topic) {
    if (parts.length !== 1) {
        log.warn('mqtt ignoring unexpected topic', topic);
        return;
    }
    const item = parts[0];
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

    // explicit re-read (status, presets, device, group, metadata)
    if (item === 'refresh') {
        return device.refresh(refreshTarget(value));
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
    // rejections (device unreachable, "Failed") propagate to the core's set handling (warn)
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
 * start
 */

log.info('wiim trying to connect', apiUrl, upnp ? `(upnp port ${config.upnpPort})` : '(upnp off)');
device.start().catch((err) => {
    log.error('device start failed:', err.message || err);
});
adapter.start();
