/**
 * Home Assistant MQTT discovery (device-based, HA >= 2024.11).
 * https://www.home-assistant.io/integrations/mqtt/#device-discovery-payload
 *
 * HA has no MQTT media_player platform, so the streamer is exposed as a bundle of entities:
 * number (volume), switches (mute, shuffle), selects (source, repeat, preset), buttons
 * (play/pause/stop/next/prev/toggle), sensors (track + diagnostics), an image (album art)
 * and an update entity (firmware).
 */

import {REPEAT_MODES, SWITCHABLE_SOURCES} from './commands.js';

const BUTTONS = [
    {item: 'play', name: 'Play', icon: 'mdi:play'},
    {item: 'pause', name: 'Pause', icon: 'mdi:pause'},
    {item: 'stop', name: 'Stop', icon: 'mdi:stop'},
    {item: 'next', name: 'Next', icon: 'mdi:skip-next'},
    {item: 'prev', name: 'Previous', icon: 'mdi:skip-previous'},
    {item: 'toggle', name: 'Play/Pause', icon: 'mdi:play-pause'},
];

const SENSORS = [
    {item: 'play_state', name: 'Play state', icon: 'mdi:play-pause'},
    {item: 'title', name: 'Title', icon: 'mdi:music-note'},
    {item: 'artist', name: 'Artist', icon: 'mdi:account-music'},
    {item: 'album', name: 'Album', icon: 'mdi:album'},
    {item: 'quality', name: 'Quality', icon: 'mdi:quality-high'},
    {item: 'sample_rate', name: 'Sample rate', icon: 'mdi:sine-wave', unit: 'Hz'},
    {item: 'bit_depth', name: 'Bit depth', icon: 'mdi:numeric'},
    {item: 'bitrate', name: 'Bitrate', icon: 'mdi:speedometer', unit: 'kbit/s'},
    {item: 'origin_source', name: 'Origin', icon: 'mdi:cloud-outline'},
    {item: 'duration', name: 'Duration', icon: 'mdi:timer-outline', unit: 's'},
    {item: 'group_role', name: 'Group role', icon: 'mdi:speaker-multiple'},
    {item: 'device_name', name: 'Device name', category: 'diagnostic'},
    {item: 'model', name: 'Model', category: 'diagnostic'},
    {item: 'firmware', name: 'Firmware', category: 'diagnostic'},
    {item: 'ip', name: 'IP address', category: 'diagnostic'},
    {item: 'mac', name: 'MAC address', category: 'diagnostic'},
    {item: 'rssi', name: 'Wi-Fi signal', category: 'diagnostic', unit: 'dBm', icon: 'mdi:wifi'},
    {item: 'upnp', name: 'State source', category: 'diagnostic', icon: 'mdi:lan-connect'},
];

/**
 * Build the discovery payload.
 * @param {object} input
 * @param {string} input.name instance name / topic prefix
 * @param {string} [input.prefix] discovery prefix (default "homeassistant")
 * @param {(item: string) => *} input.get last known value of a friendly item
 * @param {{name: string, version: string, homepage?: string}} input.pkg
 * @param {boolean} [input.jsonPayloads] status payloads are {val, ts, lc} JSON
 * @param {boolean} [input.albumArtData] album_art_data topic is published
 * @returns {{topic: string, payload: object}}
 */
export function buildDiscovery({name, prefix = 'homeassistant', get, pkg, jsonPayloads = false, albumArtData = false}) {
    const id = 'wiim2mqtt_' + String(name).replace(/[^a-zA-Z0-9_-]/g, '_');
    const status = (item) => `${name}/status/${item}`;
    const set = (item) => `${name}/set/${item}`;
    const valueTemplate = jsonPayloads ? '{{ value_json.val }}' : undefined;

    const common = (item, extra) => ({
        p: extra.p,
        uniq_id: `${id}_${item}`,
        name: extra.name,
        ...(extra.p !== 'button' && {stat_t: status(item)}),
        ...(valueTemplate && extra.p !== 'button' && extra.p !== 'image' && {val_tpl: valueTemplate}),
        ...(extra.icon && {ic: extra.icon}),
        ...(extra.category && {ent_cat: extra.category}),
        ...(extra.unit && {unit_of_meas: extra.unit}),
    });

    const components = {};

    components.volume = {
        ...common('volume', {p: 'number', name: 'Volume', icon: 'mdi:volume-high'}),
        cmd_t: set('volume'),
        min: 0,
        max: 100,
        step: 1,
        mode: 'slider',
    };

    components.mute = {
        ...common('mute', {p: 'switch', name: 'Mute', icon: 'mdi:volume-mute'}),
        cmd_t: set('mute'),
        pl_on: 'true',
        pl_off: 'false',
        stat_on: 'true',
        stat_off: 'false',
    };

    components.shuffle = {
        ...common('shuffle', {p: 'switch', name: 'Shuffle', icon: 'mdi:shuffle'}),
        cmd_t: set('shuffle'),
        pl_on: 'true',
        pl_off: 'false',
        stat_on: 'true',
        stat_off: 'false',
    };

    components.repeat = {
        ...common('repeat', {p: 'select', name: 'Repeat', icon: 'mdi:repeat'}),
        cmd_t: set('repeat'),
        options: REPEAT_MODES,
    };

    const sources =
        Array.isArray(get('source_list')) && get('source_list').length ? get('source_list') : SWITCHABLE_SOURCES;
    components.source = {
        ...common('source', {p: 'select', name: 'Source', icon: 'mdi:import'}),
        cmd_t: set('source'),
        options: sources,
    };

    const presets = get('preset_list');
    if (Array.isArray(presets) && presets.length) {
        components.preset = {
            ...common('preset', {p: 'select', name: 'Preset', icon: 'mdi:playlist-star'}),
            uniq_id: `${id}_preset`,
            cmd_t: set('preset'),
            // presets are fire-and-forget: no state topic, HA shows the last chosen one
            stat_t: undefined,
            val_tpl: undefined,
            options: presets.map((p) => p.name || `Preset ${p.number}`),
        };
        delete components.preset.stat_t;
        delete components.preset.val_tpl;
    }

    for (const button of BUTTONS) {
        components['button_' + button.item] = {
            ...common('button_' + button.item, {p: 'button', name: button.name, icon: button.icon}),
            cmd_t: set(button.item),
            pl_prs: 'true',
        };
    }

    for (const sensor of SENSORS) {
        if (get(sensor.item) === undefined) {
            continue;
        }
        components[sensor.item] = common(sensor.item, {p: 'sensor', ...sensor});
    }

    components.album_art = {
        p: 'image',
        uniq_id: `${id}_album_art`,
        name: 'Album art',
        ic: 'mdi:image-album',
        ...(albumArtData
            ? {image_topic: status('album_art_data'), cont_type: 'image/jpeg'}
            : {url_topic: status('album_art'), ...(jsonPayloads && {url_tpl: '{{ value_json.val }}'})}),
    };

    if (get('firmware') !== undefined) {
        components.update = {
            p: 'update',
            uniq_id: `${id}_update`,
            name: 'Firmware',
            ent_cat: 'diagnostic',
            stat_t: status('firmware_update'),
            val_tpl: jsonPayloads ? '{{ value_json.val | to_json }}' : undefined,
            dev_cla: 'firmware',
        };
        if (!jsonPayloads) {
            delete components.update.val_tpl;
        }
    }

    const payload = {
        dev: {
            ids: [id, ...(get('uuid') ? [String(get('uuid'))] : [])],
            name: name,
            mf: 'WiiM',
            ...(get('model') && {mdl: String(get('model'))}),
            ...(get('firmware') && {sw: String(get('firmware'))}),
            ...(get('mac') && {cns: [['mac', String(get('mac')).toLowerCase()]]}),
            ...(get('ip') && {cu: `https://${get('ip')}`}),
        },
        o: {
            name: pkg.name,
            sw: pkg.version,
            ...(pkg.homepage && {url: pkg.homepage}),
        },
        avty: [{t: `${name}/connected`, avty_tpl: "{{ 'online' if (value | int(0)) >= 2 else 'offline' }}"}],
        qos: 0,
        cmps: components,
    };

    return {topic: `${prefix}/device/${id}/config`, payload};
}
