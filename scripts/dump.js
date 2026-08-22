#!/usr/bin/env node

/**
 * Read-only dump of a real device for issue reports and test fixtures: http api getters,
 * the upnp description, GetInfoEx, GetKeyMapping and, with --listen <seconds>, the raw GENA
 * events received in that time.
 *
 * Usage: node scripts/dump.js <address> [--api-url <url>] [--listen 20] [--callback-host <ip>]
 */

import {HttpApi} from '../lib/api.js';
import {UpnpClient} from '../lib/upnp.js';

const args = process.argv.slice(2);
const address = args.find((a) => !a.startsWith('--'));
if (!address) {
    console.error(
        'usage: node scripts/dump.js <address> [--api-url <url>] [--listen <seconds>] [--callback-host <ip>]',
    );
    process.exit(1);
}
const opt = (name, fallback) => {
    const i = args.indexOf(name);
    return i === -1 ? fallback : args[i + 1];
};
const apiUrl = opt('--api-url', `https://${address}`);
const listen = Number(opt('--listen', 0));
const callbackHost = opt('--callback-host');

const out = {address, apiUrl, date: new Date().toISOString(), api: {}, upnp: {}};
const api = new HttpApi({baseUrl: apiUrl, timeout: 8000});

const COMMANDS = [
    'getStatusEx',
    'getPlayerStatus',
    'getMetaInfo',
    'getPresetInfo',
    'multiroom:getSlaveList',
    'EQGetStat',
    'EQGetList',
    'getNewAudioOutputHardwareMode',
    'getShutdown',
];

for (const cmd of COMMANDS) {
    try {
        out.api[cmd] = await api.command(cmd);
    } catch (err) {
        out.api[cmd] = {error: err.code, message: err.message};
    }
}
if (out.api.getPlayerStatus && typeof out.api.getPlayerStatus === 'object') {
    try {
        out.api['getPlayerStatus (decoded)'] = await api.playerStatus();
    } catch {
        // ignore
    }
}
api.close();

const upnp = new UpnpClient({host: address, callbackHost, log: {debug() {}, info() {}, warn() {}}});
try {
    out.upnp.description = await upnp.describe();
    for (const [name, fn] of [
        ['GetInfoEx', () => upnp.getInfoEx()],
        ['GetKeyMapping', () => upnp.getKeyMapping()],
        ['GetMediaInfo', () => upnp.action('AVTransport', 'GetMediaInfo', {InstanceID: 0})],
        ['GetTransportInfo', () => upnp.action('AVTransport', 'GetTransportInfo', {InstanceID: 0})],
        ['GetPositionInfo', () => upnp.action('AVTransport', 'GetPositionInfo', {InstanceID: 0})],
        ['GetVolume', () => upnp.action('RenderingControl', 'GetVolume', {InstanceID: 0, Channel: 'Master'})],
    ]) {
        try {
            out.upnp[name] = await fn();
        } catch (err) {
            out.upnp[name] = {error: err.code, message: err.message};
        }
    }
    if (listen > 0) {
        out.upnp.events = [];
        upnp.on('event', (e) => out.upnp.events.push({at: new Date().toISOString(), service: e.service, raw: e.raw}));
        upnp.on('lost', (e) =>
            out.upnp.events.push({at: new Date().toISOString(), lost: e.service, error: e.error.message}),
        );
        await upnp.subscribe(['AVTransport', 'RenderingControl', 'PlayQueue']);
        console.error(`listening for events on ${upnp.callbackUrl('<service>')} for ${listen} s ...`);
        await new Promise((resolve) => setTimeout(resolve, listen * 1000));
    }
} catch (err) {
    out.upnp.error = {code: err.code, message: err.message};
} finally {
    await upnp.stop();
}

console.log(JSON.stringify(out, null, 2));
