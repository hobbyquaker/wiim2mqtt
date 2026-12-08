/**
 * Home Assistant MQTT discovery (device-based, HA >= 2024.11) — the device block for the core's
 * `discovery()` hook. Pure: last known state in, {id, device, components} out.
 *
 * HA has no MQTT media_player platform, so the streamer is exposed as a bundle of entities:
 * number (volume), switches (mute, shuffle), selects (source, repeat, preset), buttons
 * (play/pause/stop/next/prev/toggle), sensors (track + diagnostics), an image (album art)
 * and an update entity (firmware).
 */

import {availability, entity, discoveryId} from 'mqtt-interfaces-core';
import {REPEAT_MODES, SWITCHABLE_SOURCES} from './commands.js';

export const ADAPTER = 'wiim2mqtt';

const BUTTONS = [
    {item: 'play', label: 'Play', icon: 'mdi:play'},
    {item: 'pause', label: 'Pause', icon: 'mdi:pause'},
    {item: 'stop', label: 'Stop', icon: 'mdi:stop'},
    {item: 'next', label: 'Next', icon: 'mdi:skip-next'},
    {item: 'prev', label: 'Previous', icon: 'mdi:skip-previous'},
    {item: 'toggle', label: 'Play/Pause', icon: 'mdi:play-pause'},
];

const SENSORS = [
    {item: 'play_state', label: 'Play state', icon: 'mdi:play-pause'},
    {item: 'title', label: 'Title', icon: 'mdi:music-note'},
    {item: 'artist', label: 'Artist', icon: 'mdi:account-music'},
    {item: 'album', label: 'Album', icon: 'mdi:album'},
    {item: 'quality', label: 'Quality', icon: 'mdi:quality-high'},
    {item: 'sample_rate', label: 'Sample rate', icon: 'mdi:sine-wave', unit: 'Hz'},
    {item: 'bit_depth', label: 'Bit depth', icon: 'mdi:numeric'},
    {item: 'bitrate', label: 'Bitrate', icon: 'mdi:speedometer', unit: 'kbit/s'},
    {item: 'origin_source', label: 'Origin', icon: 'mdi:cloud-outline'},
    {item: 'duration', label: 'Duration', icon: 'mdi:timer-outline', unit: 's'},
    {item: 'group_role', label: 'Group role', icon: 'mdi:speaker-multiple'},
    {item: 'device_name', label: 'Device name', category: 'diagnostic'},
    {item: 'model', label: 'Model', category: 'diagnostic'},
    {item: 'firmware', label: 'Firmware', category: 'diagnostic'},
    {item: 'ip', label: 'IP address', category: 'diagnostic'},
    {item: 'mac', label: 'MAC address', category: 'diagnostic'},
    {item: 'rssi', label: 'Wi-Fi signal', category: 'diagnostic', unit: 'dBm', icon: 'mdi:wifi'},
    {item: 'upnp', label: 'State source', category: 'diagnostic', icon: 'mdi:lan-connect'},
];

const SWITCH = {pl_on: 'true', pl_off: 'false', stat_on: 'true', stat_off: 'false'};

/** Entities that have no state topic although their platform usually has one. */
function stateless(component) {
    delete component.stat_t;
    delete component.val_tpl;
    return component;
}

/**
 * The device block for `createAdapter({discovery})`.
 * @param {object} input
 * @param {string} input.name instance name / topic prefix
 * @param {(item: string) => *} input.get last known value of a friendly item
 * @param {boolean} [input.jsonPayloads] status payloads are {val, ts, lc} JSON
 * @param {boolean} [input.albumArtData] the cover bytes are published on status/album_art_data
 * @returns {{id: string, device: object, components: Object<string, object>}}
 */
export function discoveryModel({name, get, jsonPayloads = true, albumArtData = false}) {
    const id = discoveryId(ADAPTER, name);
    const e = (item, platform, label, more = {}) => entity({id, name, item, platform, label, jsonPayloads, ...more});
    const components = {};

    components.volume = e('volume', 'number', 'Volume', {
        icon: 'mdi:volume-high',
        command: true,
        extra: {min: 0, max: 100, step: 1, mode: 'slider'},
    });
    components.mute = e('mute', 'switch', 'Mute', {icon: 'mdi:volume-mute', command: true, extra: SWITCH});
    components.shuffle = e('shuffle', 'switch', 'Shuffle', {icon: 'mdi:shuffle', command: true, extra: SWITCH});
    components.repeat = e('repeat', 'select', 'Repeat', {
        icon: 'mdi:repeat',
        command: true,
        extra: {options: REPEAT_MODES},
    });

    const sources = get('source_list');
    components.source = e('source', 'select', 'Source', {
        icon: 'mdi:import',
        command: true,
        extra: {options: Array.isArray(sources) && sources.length ? sources : SWITCHABLE_SOURCES},
    });

    const presets = get('preset_list');
    if (Array.isArray(presets) && presets.length) {
        // presets are fire-and-forget: no state topic, HA shows the last chosen one
        components.preset = stateless(
            e('preset', 'select', 'Preset', {
                icon: 'mdi:playlist-star',
                command: true,
                extra: {options: presets.map((p) => p.name || `Preset ${p.number}`)},
            }),
        );
    }

    for (const button of BUTTONS) {
        components['button_' + button.item] = e(button.item, 'button', button.label, {
            uid: 'button_' + button.item,
            icon: button.icon,
            command: true,
            extra: {pl_prs: 'true'},
        });
    }

    for (const sensor of SENSORS) {
        if (get(sensor.item) === undefined) {
            continue;
        }
        components[sensor.item] = e(sensor.item, 'sensor', sensor.label, {
            icon: sensor.icon,
            category: sensor.category,
            ...(sensor.unit && {extra: {unit_of_meas: sensor.unit}}),
        });
    }

    components.album_art = stateless(
        e('album_art', 'image', 'Album art', {
            icon: 'mdi:image-album',
            extra: albumArtData
                ? {image_topic: `${name}/status/album_art_data`, cont_type: 'image/jpeg'}
                : {
                      // Home Assistant cannot take an empty URL ("Invalid image URL"), so the URL comes
                      // from album_art_url, which keeps the last cover and never goes empty; while
                      // album_art is empty (nothing playing, no cover) the entity is unavailable
                      url_topic: `${name}/status/album_art_url`,
                      ...(jsonPayloads && {url_tpl: '{{ value_json.val }}'}),
                      avty: [
                          ...availability(name),
                          {
                              t: `${name}/status/album_art`,
                              val_tpl: jsonPayloads
                                  ? "{{ 'online' if value_json.val else 'offline' }}"
                                  : "{{ 'online' if value else 'offline' }}",
                          },
                      ],
                      avty_mode: 'all',
                  },
        }),
    );

    if (get('firmware') !== undefined) {
        components.update = e('firmware_update', 'update', 'Firmware', {
            uid: 'update',
            category: 'diagnostic',
            // the update platform wants a JSON object: unwrap the {val} envelope back into JSON
            extra: {dev_cla: 'firmware', ...(jsonPayloads && {val_tpl: '{{ value_json.val | to_json }}'})},
        });
    }

    const uuid = get('uuid');
    return {
        id,
        device: {
            ids: [id, ...(uuid ? [String(uuid)] : [])],
            mf: 'WiiM',
            ...(get('model') && {mdl: String(get('model'))}),
            ...(get('firmware') && {sw: String(get('firmware'))}),
            ...(get('mac') && {cns: [['mac', String(get('mac')).toLowerCase()]]}),
            ...(get('ip') && {cu: `https://${get('ip')}`}),
        },
        components,
    };
}
