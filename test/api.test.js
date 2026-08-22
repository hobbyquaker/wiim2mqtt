import {test, describe, after, before} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import {
    HttpApi,
    decodeHex,
    encodeHex,
    parseResponse,
    normalizePlayerStatus,
    normalizeMetaInfo,
    normalizePresetInfo,
    normalizeSlaveList,
} from '../lib/api.js';

describe('decodeHex', () => {
    test('decodes hex utf-8, leaves other strings alone', () => {
        assert.equal(decodeHex('416c62756d204e616d65'), 'Album Name');
        assert.equal(decodeHex(encodeHex('Größe ✓')), 'Größe ✓');
        assert.equal(decodeHex('unknown'), 'unknown');
        assert.equal(decodeHex(''), '');
        assert.equal(decodeHex('abc'), 'abc');
        assert.equal(decodeHex('ff'), 'ff');
    });
});

describe('parseResponse', () => {
    test('json, OK, plain text', () => {
        assert.deepEqual(parseResponse('{"vol":"39"}\n'), {vol: '39'});
        assert.equal(parseResponse('OK'), 'OK');
        assert.equal(parseResponse('  PROCESS '), 'PROCESS');
        assert.equal(parseResponse('{broken'), '{broken');
        assert.deepEqual(parseResponse('["Flat","Rock"]'), ['Flat', 'Rock']);
    });
});

describe('normalizers', () => {
    test('playerStatus converts strings and hex', () => {
        const s = normalizePlayerStatus({
            type: '0',
            mode: '10',
            loop: '4',
            eq: '0',
            status: 'play',
            curpos: '184919',
            totlen: '205000',
            plicount: '12',
            plicurr: '3',
            vol: '39',
            mute: '0',
            Title: encodeHex('Song'),
            Artist: encodeHex('Artist'),
            Album: 'unknown',
        });
        assert.equal(s.mode, 10);
        assert.equal(s.curpos, 184919);
        assert.equal(s.totlen, 205000);
        assert.equal(s.vol, 39);
        assert.equal(s.mute, false);
        assert.equal(s.title, 'Song');
        assert.equal(s.artist, 'Artist');
        assert.equal(s.album, 'unknown');
        assert.equal(normalizePlayerStatus({status: 'stop'}).title, undefined);
        assert.throws(() => normalizePlayerStatus('OK'), /unexpected/);
    });

    test('metaInfo handles unknow and missing', () => {
        assert.equal(normalizeMetaInfo({}), null);
        assert.equal(normalizeMetaInfo('OK'), null);
        assert.deepEqual(
            normalizeMetaInfo({
                metaData: {
                    title: 'T',
                    artist: 'A',
                    album: 'B',
                    albumArtURI: 'http://x/c.jpg',
                    sampleRate: '44100',
                    bitDepth: '16',
                    bitRate: 'unknow',
                },
            }),
            {
                title: 'T',
                artist: 'A',
                album: 'B',
                albumArt: 'http://x/c.jpg',
                sampleRate: 44100,
                bitDepth: 16,
                bitrate: null,
            },
        );
    });

    test('presets and slaves', () => {
        assert.deepEqual(
            normalizePresetInfo({preset_num: 1, preset_list: [{number: '1', name: 'R', url: 'u', source: 'S'}]}),
            [{number: 1, name: 'R', url: 'u', source: 'S', pic: ''}],
        );
        assert.deepEqual(normalizePresetInfo('OK'), []);
        assert.deepEqual(
            normalizeSlaveList({slaves: 1, slave_list: [{name: encodeHex('Kitchen'), ip: '10.0.0.2', uuid: 'u'}]}),
            [{name: 'Kitchen', ip: '10.0.0.2', uuid: 'u', version: ''}],
        );
    });
});

describe('HttpApi', () => {
    let server;
    let api;
    const seen = [];
    let behaviour = () => ({status: 200, body: 'OK'});

    before(async () => {
        server = http.createServer((req, res) => {
            const cmd = new URL(req.url, 'http://x').searchParams.get('command');
            seen.push(cmd);
            const {status, body, delay = 0} = behaviour(cmd);
            setTimeout(() => {
                res.writeHead(status, {'Content-Type': 'text/html'});
                res.end(body);
            }, delay);
        });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        api = new HttpApi({baseUrl: `http://127.0.0.1:${server.address().port}/`, timeout: 300});
    });

    after(async () => {
        api.close();
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    });

    test('encodes the command and normalises responses', async () => {
        behaviour = (cmd) => ({status: 200, body: cmd === 'getPlayerStatus' ? '{"vol":"5","status":"play"}' : 'OK'});
        assert.equal(await api.command('setPlayerCmd:vol:12'), 'OK');
        assert.equal(seen.at(-1), 'setPlayerCmd:vol:12');
        const status = await api.playerStatus();
        assert.equal(status.vol, 5);
        assert.equal(await api.setPlayerCmd('switchmode', 'line-in'), 'OK');
        assert.equal(seen.at(-1), 'setPlayerCmd:switchmode:line-in');
    });

    test('typed errors', async () => {
        behaviour = () => ({status: 200, body: '{"status":"Failed"}'});
        await assert.rejects(api.command('EQLoad:x'), (err) => err.code === 'EFAILED');
        behaviour = () => ({status: 200, body: 'unknown command'});
        await assert.rejects(api.command('bogus'), (err) => err.code === 'EUNKNOWN');
        assert.equal(await api.metaInfo(), null);
        behaviour = () => ({status: 500, body: 'nope'});
        await assert.rejects(api.command('x'), (err) => err.code === 'EHTTP' && err.statusCode === 500);
        behaviour = () => ({status: 200, body: 'OK', delay: 600});
        await assert.rejects(api.command('slow'), (err) => err.code === 'ETIMEDOUT');
    });

    test('connection failures are ECONNFAILED', async () => {
        // a port that was just released → ECONNREFUSED
        const probe = http.createServer();
        await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
        const port = probe.address().port;
        await new Promise((resolve) => probe.close(resolve));
        const dead = new HttpApi({baseUrl: `http://127.0.0.1:${port}`, timeout: 500});
        await assert.rejects(dead.command('getStatusEx'), (err) => err.code === 'ECONNFAILED');
        dead.close();
    });

    test('requests are serialised', async () => {
        const order = [];
        behaviour = (cmd) => {
            order.push('start ' + cmd);
            return {status: 200, body: 'OK', delay: cmd === 'a' ? 50 : 0};
        };
        await Promise.all([api.command('a'), api.command('b')]);
        assert.deepEqual(order, ['start a', 'start b']);
    });
});
