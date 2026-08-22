import {test, describe} from 'node:test';
import assert from 'node:assert/strict';

import {
    commandFor,
    LOOP,
    LOOPMODE_SET,
    loopToRepeatShuffle,
    loopmodeFor,
    sourceFromMode,
    sourceFromMedium,
    switchmodeFor,
    toSeconds,
    SET_ITEMS,
    SWITCHABLE_SOURCES,
} from '../lib/commands.js';

const state = {
    volume: 20,
    shuffle: false,
    repeat: 'off',
    preset_list: [
        {number: 1, name: 'Radio One'},
        {number: 2, name: 'Jazz'},
    ],
    preset_max: 20,
    group_master: '10.0.0.1',
    ip: '10.0.0.5',
    group_slaves: [{name: 'Kitchen', ip: '10.0.0.7'}],
};
const get = (item) => state[item];

describe('enum tables', () => {
    test('loop read values round-trip through loopmode set values', () => {
        for (const [read, rs] of Object.entries(LOOP)) {
            const setValue = loopmodeFor(rs.repeat, rs.shuffle);
            assert.ok(setValue !== undefined, `loop ${read}`);
        }
        assert.equal(loopmodeFor('all', false), -1);
        assert.equal(loopmodeFor('off', false), 0);
        assert.equal(LOOPMODE_SET['one:true'], 5);
        assert.deepEqual(loopToRepeatShuffle('99'), {repeat: 'off', shuffle: false});
        assert.deepEqual(loopToRepeatShuffle(2), {repeat: 'all', shuffle: true});
    });

    test('sources', () => {
        assert.equal(sourceFromMode(31), 'spotify');
        assert.equal(sourceFromMode('41'), 'bluetooth');
        assert.equal(sourceFromMode(77), 'mode_77');
        assert.equal(sourceFromMedium('LINE-IN'), 'line_in');
        assert.equal(sourceFromMedium('hdmi'), 'hdmi');
        assert.equal(sourceFromMedium('NETWORK'), undefined);
        assert.equal(switchmodeFor('line_in'), 'line-in');
        assert.equal(switchmodeFor('spotify'), undefined);
        assert.ok(SWITCHABLE_SOURCES.includes('bluetooth') && !SWITCHABLE_SOURCES.includes('airplay'));
    });

    test('toSeconds', () => {
        assert.equal(toSeconds(12.4), 12);
        assert.equal(toSeconds('1:05'), 65);
        assert.equal(toSeconds('1:00:01'), 3601);
        assert.equal(toSeconds('abc'), undefined);
        assert.equal(toSeconds(-1), undefined);
    });
});

describe('commandFor', () => {
    test('volume and mute', () => {
        assert.deepEqual(commandFor('volume', 12, get), {api: 'setPlayerCmd:vol:12', verify: ['volume']});
        assert.equal(commandFor('volume', '250', get).api, 'setPlayerCmd:vol:100');
        assert.throws(() => commandFor('volume', 'loud', get), /invalid volume/);
        assert.equal(commandFor('volume_up', undefined, get).api, 'setPlayerCmd:vol:25');
        assert.equal(commandFor('volume_down', 30, get).api, 'setPlayerCmd:vol:0');
        assert.throws(() => commandFor('volume_up', 0, get), /invalid step/);
        assert.throws(() => commandFor('volume_up', undefined, () => undefined), /unknown/);
        assert.equal(commandFor('mute', 'on', get).api, 'setPlayerCmd:mute:1');
        assert.equal(commandFor('mute', 0, get).api, 'setPlayerCmd:mute:0');
        assert.throws(() => commandFor('mute', 'maybe', get));
    });

    test('transport', () => {
        assert.equal(commandFor('play', undefined, get).api, 'setPlayerCmd:resume');
        assert.equal(commandFor('play', true, get).api, 'setPlayerCmd:resume');
        assert.equal(commandFor('play', 'http://x/y.mp3', get).api, 'setPlayerCmd:play:http://x/y.mp3');
        assert.equal(commandFor('pause', undefined, get).api, 'setPlayerCmd:pause');
        assert.equal(commandFor('stop', 1, get).api, 'setPlayerCmd:stop');
        assert.equal(commandFor('next', 1, get).api, 'setPlayerCmd:next');
        assert.equal(commandFor('prev', 1, get).api, 'setPlayerCmd:prev');
        assert.equal(commandFor('toggle', 1, get).api, 'setPlayerCmd:onepause');
        assert.equal(commandFor('play_state', 'paused', get).api, 'setPlayerCmd:pause');
        assert.equal(commandFor('play_state', 'playing', get).api, 'setPlayerCmd:resume');
        assert.throws(() => commandFor('play_state', 'dancing', get));
        assert.equal(commandFor('seek', '1:30', get).api, 'setPlayerCmd:seek:90');
        assert.equal(commandFor('position', 5, get).api, 'setPlayerCmd:seek:5');
    });

    test('source, repeat, shuffle', () => {
        assert.equal(commandFor('source', 'Bluetooth', get).api, 'setPlayerCmd:switchmode:bluetooth');
        assert.throws(() => commandFor('source', 'spotify', get), /cannot be selected/);
        assert.equal(commandFor('repeat', 'all', get).api, 'setPlayerCmd:loopmode:-1');
        assert.equal(commandFor('repeat', 'one', get).api, 'setPlayerCmd:loopmode:1');
        assert.equal(commandFor('shuffle', true, get).api, 'setPlayerCmd:loopmode:3');
        assert.equal(
            commandFor('shuffle', true, (i) => (i === 'repeat' ? 'all' : undefined)).api,
            'setPlayerCmd:loopmode:2',
        );
        assert.throws(() => commandFor('repeat', 'twice', get));
    });

    test('presets by number and name', () => {
        assert.deepEqual(commandFor('preset', 3, get), {
            api: 'MCUKeyShortClick:3',
            verify: ['title', 'source', 'play_state'],
        });
        assert.equal(commandFor('preset', 'jazz', get).api, 'MCUKeyShortClick:2');
        assert.throws(() => commandFor('preset', 21, get), /out of range/);
        assert.throws(() => commandFor('preset', 'Classical', get), /unknown preset/);
        assert.equal(commandFor('preset', 12, () => undefined).api, 'MCUKeyShortClick:12');
        assert.throws(() => commandFor('preset', 13, () => undefined), /1\.\.12/);
    });

    test('multiroom', () => {
        assert.equal(
            commandFor('join', '10.0.0.1', get).api,
            'ConnectMasterAp:JoinGroupMaster:eth10.0.0.1:wifi0.0.0.0',
        );
        assert.throws(() => commandFor('join', 'kitchen', get), /ip address/);
        assert.deepEqual(commandFor('leave', undefined, get), {
            api: 'multiroom:SlaveKickout:10.0.0.5',
            target: 'master',
            verify: ['group_role'],
        });
        assert.throws(() => commandFor('leave', undefined, () => undefined), /not in a group/);
        assert.equal(commandFor('ungroup', undefined, get).api, 'multiroom:Ungroup');
        assert.equal(commandFor('kick', 'kitchen', get).api, 'multiroom:SlaveKickout:10.0.0.7');
        assert.equal(commandFor('kick', '10.0.0.9', get).api, 'multiroom:SlaveKickout:10.0.0.9');
        assert.throws(() => commandFor('kick', 'garage', get));
    });

    test('reboot, cmd, unknown', () => {
        assert.equal(commandFor('reboot', undefined, get).api, 'reboot');
        assert.deepEqual(commandFor('reboot', false, get), {noop: true});
        assert.deepEqual(commandFor('cmd', 'EQOn', get), {api: 'EQOn', raw: true});
        assert.throws(() => commandFor('eq', 1, get), /unknown item/);
    });

    test('every SET_ITEM is handled', () => {
        for (const item of SET_ITEMS) {
            assert.doesNotThrow(() => {
                try {
                    commandFor(item, undefined, get);
                } catch (err) {
                    if (/unknown item/.test(err.message)) {
                        throw err;
                    }
                }
            }, item);
        }
    });
});
