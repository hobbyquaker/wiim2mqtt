import {test, describe} from 'node:test';
import assert from 'node:assert/strict';
import {devicePayload} from 'mqtt-interfaces-core';

import {discoveryModel} from '../lib/hadiscovery.js';

const pkg = {name: 'wiim2mqtt', version: '1.0.0', homepage: 'https://github.com/hobbyquaker/wiim2mqtt'};

function model(values = {}, extra = {}) {
    return discoveryModel({name: 'wiim', get: (item) => values[item], ...extra});
}

/** What the core publishes for the model. */
function publish(m, name = 'wiim', prefix) {
    return devicePayload({pkg, name, prefix, ...m});
}

describe('discoveryModel', () => {
    test('id, topic, device and origin info', () => {
        const m = model({model: 'WiiM_Pro', firmware: '4.8.1', mac: 'AA:BB', uuid: 'U1', ip: '10.0.0.3'});
        assert.equal(m.id, 'wiim2mqtt_wiim');
        const {topic, payload} = publish(m);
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
        assert.deepEqual(payload.o, {name: 'wiim2mqtt', sw: '1.0.0', url: pkg.homepage});
        assert.equal(payload.avty[0].t, 'wiim/connected');
        assert.match(payload.avty[0].val_tpl, />= 2/);
        assert.equal(payload.cmps, m.components);
    });

    test('always present entities', () => {
        const c = model().components;
        assert.equal(c.volume.p, 'number');
        assert.equal(c.volume.cmd_t, 'wiim/set/volume');
        assert.equal(c.volume.stat_t, 'wiim/status/volume');
        assert.equal(c.volume.val_tpl, '{{ value_json.val }}');
        assert.equal(c.volume.max, 100);
        assert.equal(c.mute.p, 'switch');
        assert.equal(c.mute.pl_on, 'true');
        assert.equal(c.shuffle.stat_off, 'false');
        assert.deepEqual(c.repeat.options, ['off', 'one', 'all']);
        assert.equal(c.source.p, 'select');
        assert.ok(c.source.options.includes('bluetooth'));
        assert.equal(c.button_play.p, 'button');
        assert.equal(c.button_play.cmd_t, 'wiim/set/play');
        assert.equal(c.button_play.pl_prs, 'true');
        assert.equal(c.button_play.stat_t, undefined);
        assert.equal(c.album_art.p, 'image');
        assert.equal(c.album_art.url_topic, 'wiim/status/album_art_url');
        assert.equal(c.album_art.url_tpl, '{{ value_json.val }}');
        assert.equal(c.album_art.stat_t, undefined);
        assert.equal(c.preset, undefined);
        assert.equal(c.title, undefined);
        assert.equal(c.update, undefined);
    });

    test('learned lists and sensors', () => {
        const c = model({
            source_list: ['wifi', 'hdmi'],
            preset_list: [
                {number: 1, name: 'Radio'},
                {number: 2, name: ''},
            ],
            title: 'x',
            sample_rate: 44100,
            firmware: '1',
            model: 'M',
        }).components;
        assert.deepEqual(c.source.options, ['wifi', 'hdmi']);
        assert.deepEqual(c.preset.options, ['Radio', 'Preset 2']);
        assert.equal(c.preset.cmd_t, 'wiim/set/preset');
        assert.equal(c.preset.stat_t, undefined);
        assert.equal(c.preset.val_tpl, undefined);
        assert.equal(c.title.p, 'sensor');
        assert.equal(c.title.cmd_t, undefined);
        assert.equal(c.sample_rate.unit_of_meas, 'Hz');
        assert.equal(c.model.ent_cat, 'diagnostic');
        assert.equal(c.update.p, 'update');
        assert.equal(c.update.dev_cla, 'firmware');
        assert.equal(c.update.stat_t, 'wiim/status/firmware_update');
        assert.equal(c.update.val_tpl, '{{ value_json.val | to_json }}');
    });

    test('album art: an empty URL never reaches the image entity, which is unavailable without a cover', () => {
        const art = model().components.album_art;
        // the URL topic is the one that never goes empty; album_art itself only drives availability
        assert.equal(art.url_topic, 'wiim/status/album_art_url');
        assert.equal(art.avty_mode, 'all');
        assert.equal(art.avty.length, 2);
        assert.equal(art.avty[0].t, 'wiim/connected');
        assert.deepEqual(art.avty[1], {
            t: 'wiim/status/album_art',
            val_tpl: "{{ 'online' if value_json.val else 'offline' }}",
        });
        // only the keys Home Assistant's availability list schema allows
        for (const entry of art.avty) {
            assert.deepEqual(Object.keys(entry).sort(), ['t', 'val_tpl']);
        }
        const plain = model({}, {jsonPayloads: false}).components.album_art;
        assert.equal(plain.url_tpl, undefined);
        assert.equal(plain.avty[1].val_tpl, "{{ 'online' if value else 'offline' }}");
    });

    test('plain payloads drop the value templates; album art data switches to the image topic', () => {
        const c = model({firmware: '1'}, {jsonPayloads: false, albumArtData: true}).components;
        assert.equal(c.volume.val_tpl, undefined);
        assert.equal(c.update.val_tpl, undefined);
        assert.equal(c.album_art.image_topic, 'wiim/status/album_art_data');
        assert.equal(c.album_art.cont_type, 'image/jpeg');
        assert.equal(c.album_art.url_topic, undefined);
        assert.equal(c.album_art.url_tpl, undefined);
        assert.equal(c.album_art.avty, undefined);
    });

    test('unique ids are stable (0.1 compatible), distinct and slash-free', () => {
        const c = model({preset_list: [{number: 1, name: 'a'}], title: 't', firmware: 'f'}).components;
        const ids = Object.values(c).map((x) => x.uniq_id);
        assert.equal(new Set(ids).size, ids.length);
        assert.ok(ids.every((id) => id.startsWith('wiim2mqtt_wiim_') && !id.includes('/')));
        assert.equal(c.button_play.uniq_id, 'wiim2mqtt_wiim_button_play');
        assert.equal(c.update.uniq_id, 'wiim2mqtt_wiim_update');
        assert.equal(c.album_art.uniq_id, 'wiim2mqtt_wiim_album_art');
        assert.equal(c.preset.uniq_id, 'wiim2mqtt_wiim_preset');
    });

    test('custom prefix and unsafe names', () => {
        const m = discoveryModel({name: 'wiim living', get: () => undefined});
        assert.equal(m.id, 'wiim2mqtt_wiim_living');
        assert.equal(publish(m, 'wiim living', 'ha').topic, 'ha/device/wiim2mqtt_wiim_living/config');
    });
});
