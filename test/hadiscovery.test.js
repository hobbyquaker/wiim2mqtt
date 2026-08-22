import {test, describe} from 'node:test';
import assert from 'node:assert/strict';

import {buildDiscovery} from '../lib/hadiscovery.js';

const pkg = {name: 'wiim2mqtt', version: '0.1.0', homepage: 'https://github.com/hobbyquaker/wiim2mqtt'};

function discovery(values = {}, extra = {}) {
    return buildDiscovery({name: 'wiim', get: (item) => values[item], pkg, ...extra});
}

describe('buildDiscovery', () => {
    test('topic and device / origin info', () => {
        const {topic, payload} = discovery({
            model: 'WiiM_Pro',
            firmware: '4.8.1',
            mac: 'AA:BB',
            uuid: 'U1',
            ip: '10.0.0.3',
        });
        assert.equal(topic, 'homeassistant/device/wiim2mqtt_wiim/config');
        assert.deepEqual(payload.dev, {
            ids: ['wiim2mqtt_wiim', 'U1'],
            name: 'wiim',
            mf: 'WiiM',
            mdl: 'WiiM_Pro',
            sw: '4.8.1',
            cns: [['mac', 'aa:bb']],
            cu: 'https://10.0.0.3',
        });
        assert.deepEqual(payload.o, {name: 'wiim2mqtt', sw: '0.1.0', url: pkg.homepage});
        assert.equal(payload.avty[0].t, 'wiim/connected');
        assert.match(payload.avty[0].avty_tpl, />= 2/);
    });

    test('always present entities', () => {
        const {payload} = discovery();
        const c = payload.cmps;
        assert.equal(c.volume.p, 'number');
        assert.equal(c.volume.cmd_t, 'wiim/set/volume');
        assert.equal(c.volume.stat_t, 'wiim/status/volume');
        assert.equal(c.mute.p, 'switch');
        assert.equal(c.shuffle.pl_on, 'true');
        assert.deepEqual(c.repeat.options, ['off', 'one', 'all']);
        assert.equal(c.source.p, 'select');
        assert.ok(c.source.options.includes('bluetooth'));
        assert.equal(c.button_play.p, 'button');
        assert.equal(c.button_play.cmd_t, 'wiim/set/play');
        assert.equal(c.button_play.stat_t, undefined);
        assert.equal(c.album_art.p, 'image');
        assert.equal(c.album_art.url_topic, 'wiim/status/album_art');
        assert.equal(c.preset, undefined);
        assert.equal(c.title, undefined);
        assert.equal(c.update, undefined);
    });

    test('learned lists and sensors', () => {
        const {payload} = discovery({
            source_list: ['wifi', 'hdmi'],
            preset_list: [
                {number: 1, name: 'Radio'},
                {number: 2, name: ''},
            ],
            title: 'x',
            sample_rate: 44100,
            firmware: '1',
            model: 'M',
        });
        const c = payload.cmps;
        assert.deepEqual(c.source.options, ['wifi', 'hdmi']);
        assert.deepEqual(c.preset.options, ['Radio', 'Preset 2']);
        assert.equal(c.preset.cmd_t, 'wiim/set/preset');
        assert.equal(c.preset.stat_t, undefined);
        assert.equal(c.title.p, 'sensor');
        assert.equal(c.sample_rate.unit_of_meas, 'Hz');
        assert.equal(c.model.ent_cat, 'diagnostic');
        assert.equal(c.update.p, 'update');
        assert.equal(c.update.stat_t, 'wiim/status/firmware_update');
    });

    test('json payloads and album art data', () => {
        const {payload} = discovery({firmware: '1'}, {jsonPayloads: true, albumArtData: true});
        assert.equal(payload.cmps.volume.val_tpl, '{{ value_json.val }}');
        assert.equal(payload.cmps.album_art.image_topic, 'wiim/status/album_art_data');
        assert.equal(payload.cmps.album_art.url_topic, undefined);
        assert.match(payload.cmps.update.val_tpl, /value_json/);
    });

    test('unique ids are stable and distinct', () => {
        const {payload} = discovery({preset_list: [{number: 1, name: 'a'}], title: 't', firmware: 'f'});
        const ids = Object.values(payload.cmps).map((c) => c.uniq_id);
        assert.equal(new Set(ids).size, ids.length);
        assert.ok(ids.every((id) => id.startsWith('wiim2mqtt_wiim_')));
    });

    test('custom prefix and unsafe names', () => {
        const {topic} = buildDiscovery({name: 'wiim living', prefix: 'ha', get: () => undefined, pkg});
        assert.equal(topic, 'ha/device/wiim2mqtt_wiim_living/config');
    });
});
