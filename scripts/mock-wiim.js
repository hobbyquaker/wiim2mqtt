#!/usr/bin/env node

/**
 * A fake WiiM for tests and the e2e smoke test: a subset of the http api (plain http, use
 * --api-url http://127.0.0.1:<port>) and a UPnP MediaRenderer with description.xml, the SOAP
 * actions GetInfoEx / GetKeyMapping and GENA subscriptions that emit LastChange events when
 * the state changes.
 *
 * Usage: node scripts/mock-wiim.js [apiPort] [upnpPort]
 * Programmatic: const mock = await createMockWiim({apiPort: 0, upnpPort: 0}); mock.close()
 */

import http from 'node:http';
import {EventEmitter} from 'node:events';

function escapeXml(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function hex(text) {
    return Buffer.from(String(text), 'utf8').toString('hex');
}

const LOOP_READ = {'-1': 0, 0: 4, 1: 1, 2: 2, 3: 3, 5: 5};

export async function createMockWiim({apiPort = 0, upnpPort = 0, host = '127.0.0.1', log = () => {}} = {}) {
    const state = {
        status: 'stop',
        mode: 10,
        loop: 4,
        vol: 30,
        mute: false,
        curpos: 0,
        totlen: 0,
        plicount: 0,
        plicurr: 0,
        title: '',
        artist: '',
        album: '',
        albumArt: '',
        quality: '',
        rateHz: null,
        formatS: null,
        bitrate: null,
        uri: '',
        group: 0,
        slaves: [],
    };
    const device = {
        DeviceName: 'Mock WiiM',
        firmware: 'Linkplay.4.8.700000',
        Release: '20250101',
        project: 'WiiM_Pro',
        hardware: 'ALLWINNER-R328',
        uuid: 'FF31F09EA1B2C3D4E5F6A7B8',
        MAC: '00:11:22:33:44:55',
        apcli0: host,
        eth0: '0.0.0.0',
        RSSI: '-52',
        VersionUpdate: '0',
        NewVer: '0',
        preset_key: '12',
        EQ_support: 'Eq10HP_ver_1.0',
    };
    const presets = [
        {number: 1, name: 'Radio One', url: 'http://radio.example/one', source: 'Prime', picurl: ''},
        {number: 2, name: 'Jazz', url: 'http://radio.example/jazz', source: 'Tidal', picurl: ''},
    ];
    const commands = [];
    const events = new EventEmitter();
    const options = {renewStatus: 200, failSubscribe: false, notify: true};
    const subscriptions = new Map(); // sid → {service, callback, timeout}
    let sidCounter = 0;

    function metadataXml() {
        if (!state.title) {
            return '';
        }
        return (
            '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:song="www.wiimu.com/song/">' +
            '<item id="0" parentID="0" restricted="1">' +
            `<dc:title>${escapeXml(state.title)}</dc:title><upnp:artist>${escapeXml(state.artist)}</upnp:artist><upnp:album>${escapeXml(state.album)}</upnp:album>` +
            `<upnp:albumArtURI>${escapeXml(state.albumArt)}</upnp:albumArtURI>` +
            (state.quality ? `<song:actualQuality>${state.quality}</song:actualQuality>` : '') +
            (state.rateHz ? `<song:rate_hz>${state.rateHz}</song:rate_hz>` : '') +
            (state.formatS ? `<song:format_s>${state.formatS}</song:format_s>` : '') +
            (state.bitrate ? `<song:bitrate>${state.bitrate}</song:bitrate>` : '') +
            `<res protocolInfo="http-get:*:audio/flac:*" duration="${duration(state.totlen)}">${escapeXml(state.uri)}</res>` +
            '</item></DIDL-Lite>'
        );
    }

    function duration(ms) {
        const s = Math.round(ms / 1000);
        const p = (n) => String(n).padStart(2, '0');
        return `${Math.floor(s / 3600)}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
    }

    function transportState() {
        return {play: 'PLAYING', pause: 'PAUSED_PLAYBACK', stop: 'STOPPED', loading: 'TRANSITIONING'}[state.status];
    }

    /*
     * http api
     */

    function playerStatus() {
        return {
            type: state.group ? '1' : '0',
            ch: '0',
            mode: String(state.mode),
            loop: String(state.loop),
            eq: '0',
            status: state.status,
            curpos: String(state.curpos),
            offset_pts: String(state.curpos),
            totlen: String(state.totlen),
            Title: hex(state.title),
            Artist: hex(state.artist),
            Album: hex(state.album),
            alarmflag: '0',
            plicount: String(state.plicount),
            plicurr: String(state.plicurr),
            vol: String(state.vol),
            mute: state.mute ? '1' : '0',
        };
    }

    function handleCommand(cmd) {
        commands.push(cmd);
        log('api <', cmd);
        const [name, ...args] = cmd.split(':');
        switch (name) {
            case 'getStatusEx':
                return {...device, group: String(state.group), ssid: hex('MockWifi')};
            case 'getPlayerStatus':
                return playerStatus();
            case 'getMetaInfo':
                if (!state.title) {
                    return {metaData: {}};
                }
                return {
                    metaData: {
                        album: state.album,
                        title: state.title,
                        artist: state.artist,
                        albumArtURI: state.albumArt,
                        sampleRate: state.rateHz ? String(state.rateHz) : 'unknow',
                        bitDepth: state.formatS ? String(state.formatS) : 'unknow',
                        bitRate: state.bitrate ? String(state.bitrate) : 'unknow',
                    },
                };
            case 'getPresetInfo':
                return {preset_num: presets.length, preset_list: presets};
            case 'multiroom':
                if (args[0] === 'getSlaveList') {
                    return {slaves: state.slaves.length, wmrm_version: '4.2', slave_list: state.slaves};
                }
                if (args[0] === 'Ungroup') {
                    state.slaves = [];
                    return 'OK';
                }
                if (args[0] === 'SlaveKickout') {
                    state.slaves = state.slaves.filter((s) => s.ip !== args[1]);
                    return 'OK';
                }
                return 'unknown command';
            case 'ConnectMasterAp':
                state.group = 1;
                state.mode = 99;
                return 'OK';
            case 'MCUKeyShortClick': {
                const preset = presets.find((p) => p.number === Number(args[0]));
                if (!preset) {
                    return 'OK';
                }
                setTrack({title: preset.name, artist: 'Radio', album: '', uri: preset.url});
                setStatus('play');
                state.mode = 10;
                return 'OK';
            }
            case 'reboot':
                return {status: 'OK'};
            case 'EQOn':
            case 'EQOff':
                return {status: 'OK'};
            case 'setPlayerCmd':
                return playerCmd(args);
            default:
                return 'unknown command';
        }
    }

    function playerCmd(args) {
        switch (args[0]) {
            case 'vol':
                state.vol = Math.max(0, Math.min(100, Number(args[1])));
                emitRendering({Volume: state.vol});
                return 'OK';
            case 'mute':
                state.mute = args[1] === '1';
                emitRendering({Mute: state.mute ? '1' : '0'});
                return 'OK';
            case 'pause':
                setStatus('pause');
                return 'OK';
            case 'resume':
                setStatus('play');
                return 'OK';
            case 'onepause':
                setStatus(state.status === 'play' ? 'pause' : 'play');
                return 'OK';
            case 'stop':
                setStatus('stop');
                return 'OK';
            case 'next':
                setTrack({title: 'Next Track', artist: state.artist, album: state.album, uri: 'http://x/next.flac'});
                setStatus('play');
                return 'OK';
            case 'prev':
                setTrack({
                    title: 'Previous Track',
                    artist: state.artist,
                    album: state.album,
                    uri: 'http://x/prev.flac',
                });
                setStatus('play');
                return 'OK';
            case 'seek':
                state.curpos = Number(args[1]) * 1000;
                emitTransport({RelativeTimePosition: duration(state.curpos)});
                return 'OK';
            case 'loopmode':
                state.loop = LOOP_READ[args[1]] ?? 4;
                emitTransport({LoopMode: String(state.loop)});
                return 'OK';
            case 'switchmode': {
                const modes = {wifi: 10, 'line-in': 40, bluetooth: 41, optical: 43, udisk: 11};
                state.mode = modes[args[1]] ?? 10;
                emitTransport({
                    PlaybackStorageMedium:
                        {40: 'LINE-IN', 41: 'BLUETOOTH', 43: 'OPTICAL', 11: 'USB'}[state.mode] || 'NETWORK',
                });
                return 'OK';
            }
            case 'play':
                setTrack({title: 'Stream', artist: '', album: '', uri: args.slice(1).join(':')});
                setStatus('play');
                return 'OK';
            default:
                return 'unknown command';
        }
    }

    function setStatus(status) {
        if (state.status === status) {
            return;
        }
        state.status = status;
        if (status === 'stop') {
            setTrack({title: '', artist: '', album: '', uri: ''});
        }
        emitTransport({TransportState: transportState()});
    }

    function setTrack(track) {
        Object.assign(state, {
            title: track.title,
            artist: track.artist,
            album: track.album,
            uri: track.uri,
            albumArt: track.albumArt || (track.title ? 'http://art.example/cover.jpg' : ''),
            quality: track.quality || (track.title ? 'LOSSLESS' : ''),
            rateHz: track.rateHz ?? (track.title ? 44100 : null),
            formatS: track.formatS ?? (track.title ? 16 : null),
            bitrate: track.bitrate ?? (track.title ? 1411 : null),
            totlen: track.totlen ?? (track.title ? 205000 : 0),
            curpos: 0,
        });
        state.plicount = track.title ? 1 : 0;
        state.plicurr = track.title ? 1 : 0;
        emitTransport({
            CurrentTrackMetaData: metadataXml(),
            AVTransportURIMetaData: metadataXml(),
            CurrentTrackDuration: duration(state.totlen),
            RelativeTimePosition: duration(0),
        });
    }

    const apiServer = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://x');
        if (url.pathname !== '/httpapi.asp') {
            res.writeHead(404);
            res.end();
            return;
        }
        const cmd = url.searchParams.get('command') || '';
        const result = handleCommand(cmd);
        res.writeHead(200, {'Content-Type': 'text/html'});
        res.end(typeof result === 'string' ? result : JSON.stringify(result));
    });

    /*
     * upnp
     */

    function lastChange(service, vars) {
        const ns =
            service === 'AVTransport'
                ? 'urn:schemas-upnp-org:metadata-1-0/AVT/'
                : 'urn:schemas-upnp-org:metadata-1-0/RCS/';
        const body = Object.entries(vars)
            .map(
                ([k, v]) => `<${k}${service === 'RenderingControl' ? ' channel="Master"' : ''} val="${escapeXml(v)}"/>`,
            )
            .join('');
        return `<Event xmlns="${ns}"><InstanceID val="0">${body}</InstanceID></Event>`;
    }

    function notify(service, vars) {
        for (const [sid, sub] of subscriptions) {
            if (sub.service !== service || !options.notify) {
                continue;
            }
            const body =
                '<?xml version="1.0"?><e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>' +
                escapeXml(lastChange(service, vars)) +
                '</LastChange></e:property></e:propertyset>';
            const req = http.request(sub.callback, {
                method: 'NOTIFY',
                headers: {
                    'Content-Type': 'text/xml; charset="utf-8"',
                    NT: 'upnp:event',
                    NTS: 'upnp:propchange',
                    SID: sid,
                    SEQ: String(sub.seq++),
                    'Content-Length': Buffer.byteLength(body),
                },
                timeout: 2000,
            });
            req.on('error', (err) => log('notify failed', err.message));
            req.on('timeout', () => req.destroy());
            req.end(body);
            events.emit('notify', {service, vars, sid});
        }
    }

    function emitTransport(vars) {
        notify('AVTransport', vars);
    }

    function emitRendering(vars) {
        notify('RenderingControl', vars);
    }

    function fullAvTransport() {
        return {
            TransportState: transportState(),
            CurrentTrackMetaData: metadataXml(),
            AVTransportURIMetaData: metadataXml(),
            CurrentTrackDuration: duration(state.totlen),
            RelativeTimePosition: duration(state.curpos),
            LoopMode: String(state.loop),
            PlaybackStorageMedium: 'NETWORK',
        };
    }

    function soapResponse(action, serviceType, values) {
        const body = Object.entries(values)
            .map(([k, v]) => `<${k}>${escapeXml(v)}</${k}>`)
            .join('');
        return (
            '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">' +
            `<s:Body><u:${action}Response xmlns:u="${serviceType}">${body}</u:${action}Response></s:Body></s:Envelope>`
        );
    }

    function keyMapping() {
        const keys = presets
            .map(
                (p) =>
                    `<Key${p.number}><Name>${escapeXml(p.name)}</Name><Source>${p.source}</Source><PicUrl>${p.picurl}</PicUrl><Url>${escapeXml(p.url)}</Url></Key${p.number}>`,
            )
            .join('');
        return `<?xml version="1.0" encoding="UTF-8"?><KeyList><MaxNumber>20</MaxNumber>${keys}</KeyList>`;
    }

    const upnpServer = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const body = Buffer.concat(chunks).toString('utf8');
            const url = req.url;
            log('upnp <', req.method, url);
            if (req.method === 'GET' && url === '/description.xml') {
                res.writeHead(200, {'Content-Type': 'text/xml'});
                res.end(description());
                return;
            }
            if (req.method === 'POST' && url.startsWith('/upnp/control/')) {
                const action = /SOAPACTION/i.test(Object.keys(req.headers).join(' '))
                    ? String(req.headers.soapaction).replace(/"/g, '').split('#')[1]
                    : undefined;
                const service = url.split('/').pop();
                if (service === 'rendertransport1' && action === 'GetInfoEx') {
                    res.writeHead(200, {'Content-Type': 'text/xml'});
                    res.end(
                        soapResponse('GetInfoEx', 'urn:schemas-upnp-org:service:AVTransport:1', {
                            CurrentTransportState: transportState(),
                            CurrentTransportStatus: 'OK',
                            Track: '1',
                            TrackDuration: duration(state.totlen),
                            TrackMetaData: metadataXml(),
                            TrackURI: state.uri,
                            RelTime: duration(state.curpos),
                            LoopMode: String(state.loop),
                            PlayMedium: 'NETWORK',
                            TrackSource: 'Prime',
                            CurrentVolume: String(state.vol),
                            CurrentMute: state.mute ? '1' : '0',
                        }),
                    );
                    return;
                }
                if (service === 'PlayQueue1' && action === 'GetKeyMapping') {
                    res.writeHead(200, {'Content-Type': 'text/xml'});
                    res.end(
                        soapResponse('GetKeyMapping', 'urn:schemas-wiimu-com:service:PlayQueue:1', {
                            QueueContext: keyMapping(),
                        }),
                    );
                    return;
                }
                res.writeHead(500, {'Content-Type': 'text/xml'});
                res.end(
                    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0"><errorCode>401</errorCode><errorDescription>Invalid Action</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>',
                );
                return;
            }
            if (url.startsWith('/upnp/event/')) {
                const service = {
                    rendertransport1: 'AVTransport',
                    rendercontrol1: 'RenderingControl',
                    PlayQueue1: 'PlayQueue',
                }[url.split('/').pop()];
                if (req.method === 'SUBSCRIBE' && req.headers.sid) {
                    const sub = subscriptions.get(req.headers.sid);
                    if (!sub || options.renewStatus !== 200) {
                        res.writeHead(options.renewStatus === 200 ? 412 : options.renewStatus);
                        res.end();
                        return;
                    }
                    res.writeHead(200, {SID: req.headers.sid, TIMEOUT: 'Second-1800'});
                    res.end();
                    events.emit('renew', {service, sid: req.headers.sid});
                    return;
                }
                if (req.method === 'SUBSCRIBE') {
                    if (options.failSubscribe) {
                        res.writeHead(500);
                        res.end();
                        return;
                    }
                    const sid = `uuid:mock-${++sidCounter}`;
                    const callback = String(req.headers.callback || '').replace(/^<|>$/g, '');
                    subscriptions.set(sid, {service, callback, seq: 0});
                    res.writeHead(200, {SID: sid, TIMEOUT: 'Second-1800'});
                    res.end();
                    events.emit('subscribe', {service, sid, callback});
                    // initial event with the full state
                    setTimeout(() => {
                        if (service === 'AVTransport') {
                            notify('AVTransport', fullAvTransport());
                        } else if (service === 'RenderingControl') {
                            notify('RenderingControl', {Volume: String(state.vol), Mute: state.mute ? '1' : '0'});
                        } else {
                            for (const [s, sub] of subscriptions) {
                                if (s === sid) {
                                    const req2 = http.request(sub.callback, {
                                        method: 'NOTIFY',
                                        headers: {
                                            SID: sid,
                                            NT: 'upnp:event',
                                            NTS: 'upnp:propchange',
                                            'Content-Type': 'text/xml',
                                        },
                                    });
                                    req2.on('error', () => {});
                                    req2.end(
                                        '<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><PlayQueueState>0</PlayQueueState></e:property></e:propertyset>',
                                    );
                                }
                            }
                        }
                    }, 20);
                    return;
                }
                if (req.method === 'UNSUBSCRIBE') {
                    subscriptions.delete(req.headers.sid);
                    res.writeHead(200);
                    res.end();
                    events.emit('unsubscribe', {service, sid: req.headers.sid});
                    return;
                }
            }
            res.writeHead(404);
            res.end(body ? '' : '');
        });
    });

    function description() {
        const base = `http://${host}:${upnpServer.address().port}`;
        const service = (type, id, path) =>
            `<service><serviceType>${type}</serviceType><serviceId>${id}</serviceId><SCPDURL>/upnp/${path}.xml</SCPDURL><controlURL>/upnp/control/${path}</controlURL><eventSubURL>/upnp/event/${path}</eventSubURL></service>`;
        return (
            '<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><specVersion><major>1</major><minor>0</minor></specVersion>' +
            `<URLBase>${base}</URLBase><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>` +
            `<friendlyName>${device.DeviceName}</friendlyName><manufacturer>Linkplay</manufacturer><modelName>WiiM Pro</modelName>` +
            `<UDN>uuid:${device.uuid}</UDN><serviceList>` +
            service(
                'urn:schemas-upnp-org:service:AVTransport:1',
                'urn:upnp-org:serviceId:AVTransport',
                'rendertransport1',
            ) +
            service(
                'urn:schemas-upnp-org:service:RenderingControl:1',
                'urn:upnp-org:serviceId:RenderingControl',
                'rendercontrol1',
            ) +
            service('urn:schemas-wiimu-com:service:PlayQueue:1', 'urn:wiimu-com:serviceId:PlayQueue', 'PlayQueue1') +
            '</serviceList></device></root>'
        );
    }

    await new Promise((resolve) => apiServer.listen(apiPort, host, resolve));
    await new Promise((resolve) => upnpServer.listen(upnpPort, host, resolve));

    return {
        state,
        device,
        presets,
        commands,
        options,
        events,
        subscriptions,
        apiPort: apiServer.address().port,
        upnpPort: upnpServer.address().port,
        apiUrl: `http://${host}:${apiServer.address().port}`,
        setStatus,
        setTrack,
        setVolume(vol) {
            state.vol = vol;
            emitRendering({Volume: String(vol)});
        },
        /** change state without sending events (simulates missed events) */
        silently(fn) {
            options.notify = false;
            try {
                fn();
            } finally {
                options.notify = true;
            }
        },
        async close() {
            await new Promise((resolve) => apiServer.close(resolve));
            apiServer.closeAllConnections?.();
            await new Promise((resolve) => upnpServer.close(resolve));
            upnpServer.closeAllConnections?.();
        },
    };
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('mock-wiim.js')) {
    const apiPort = Number(process.argv[2]) || 18080;
    const upnpPort = Number(process.argv[3]) || 49152;
    const mock = await createMockWiim({apiPort, upnpPort, log: (...a) => console.log(...a)});
    console.log(`mock wiim: api ${mock.apiUrl}  upnp http://127.0.0.1:${mock.upnpPort}/description.xml`);
    mock.setTrack({title: 'Mock Song', artist: 'Mock Artist', album: 'Mock Album', uri: 'http://x/mock.flac'});
    mock.setStatus('play');
    const stop = () => mock.close().then(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
}
