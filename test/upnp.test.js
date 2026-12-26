import {test, describe, before, after, afterEach} from 'node:test';
import assert from 'node:assert/strict';

import {UpnpClient, parseDescription, parseSoapResponse, detectLocalAddress} from '../lib/upnp.js';
import {createMockWiim} from '../scripts/mock-wiim.js';

const DESCRIPTION =
    '<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device>' +
    '<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>Hobbyraum</friendlyName>' +
    '<manufacturer>Linkplay</manufacturer><modelName>WiiM Pro</modelName><UDN>uuid:abc</UDN><serviceList>' +
    '<service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><serviceId>urn:upnp-org:serviceId:AVTransport</serviceId>' +
    '<controlURL>/upnp/control/rendertransport1</controlURL><eventSubURL>/upnp/event/rendertransport1</eventSubURL></service>' +
    '<service><serviceType>urn:schemas-wiimu-com:service:PlayQueue:1</serviceType><serviceId>urn:wiimu-com:serviceId:PlayQueue</serviceId>' +
    '<controlURL>/upnp/control/PlayQueue1</controlURL><eventSubURL>/upnp/event/PlayQueue1</eventSubURL></service>' +
    '</serviceList></device></root>';

function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function once(emitter, event, predicate = () => true, timeout = 3000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeout);
        const handler = (payload) => {
            if (predicate(payload)) {
                clearTimeout(timer);
                emitter.off(event, handler);
                resolve(payload);
            }
        };
        emitter.on(event, handler);
    });
}

describe('parsers', () => {
    test('parseDescription resolves urls against the base', () => {
        const d = parseDescription(DESCRIPTION, 'http://10.0.0.2:49152');
        assert.equal(d.friendlyName, 'Hobbyraum');
        assert.equal(d.model, 'WiiM Pro');
        assert.equal(d.udn, 'uuid:abc');
        assert.equal(d.services.AVTransport.controlURL, 'http://10.0.0.2:49152/upnp/control/rendertransport1');
        assert.equal(d.services.AVTransport.eventSubURL, 'http://10.0.0.2:49152/upnp/event/rendertransport1');
        assert.equal(d.services.PlayQueue.serviceType, 'urn:schemas-wiimu-com:service:PlayQueue:1');
        assert.equal(d.services.RenderingControl, undefined);
    });

    test('parseSoapResponse', () => {
        const r = parseSoapResponse(
            '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:GetInfoExResponse xmlns:u="urn:schemas-upnp-org:service:AVTransport:1"><CurrentTransportState>PLAYING</CurrentTransportState><RelTime>0:00:05</RelTime><TrackMetaData></TrackMetaData></u:GetInfoExResponse></s:Body></s:Envelope>',
            'GetInfoEx',
        );
        assert.deepEqual(r, {CurrentTransportState: 'PLAYING', RelTime: '0:00:05', TrackMetaData: ''});
        assert.throws(
            () =>
                parseSoapResponse(
                    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><s:Fault><faultcode>s:Client</faultcode><faultstring>UPnPError</faultstring><detail><UPnPError xmlns="urn:schemas-upnp-org:control-1-0"><errorCode>401</errorCode><errorDescription>Invalid Action</errorDescription></UPnPError></detail></s:Fault></s:Body></s:Envelope>',
                    'X',
                ),
            (err) => err.code === 'ESOAP' && err.errorCode === 401,
        );
    });

    test('entities in SOAP values and the description are decoded exactly once', () => {
        const soap = (value) =>
            parseSoapResponse(
                `<s:Envelope xmlns:s="s"><s:Body><u:XResponse xmlns:u="u"><V>${value}</V></u:XResponse></s:Body></s:Envelope>`,
                'X',
            ).V;
        assert.equal(soap('Tom &amp; Jerry&#39;s &#x22;Song&#x22;'), 'Tom & Jerry\'s "Song"');
        assert.equal(soap('&lt;t&gt;A &amp;amp; B &amp;#39;C&amp;#39;&lt;/t&gt;'), '<t>A &amp; B &#39;C&#39;</t>');
        assert.equal(soap('007'), '007');
        assert.equal(soap('1e5'), '1e5');
        const named = DESCRIPTION.replace('Hobbyraum', 'Kid&#39;s &amp; Co');
        assert.equal(parseDescription(named, 'http://10.0.0.2:49152').friendlyName, "Kid's & Co");
    });

    test('a SOAP value with thousands of escaped characters', () => {
        const queue = '<Key1><Name>A &amp; B</Name></Key1>'.repeat(1000);
        const escaped = queue.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const r = parseSoapResponse(
            `<s:Envelope xmlns:s="s"><s:Body><u:XResponse xmlns:u="u"><QueueContext>${escaped}</QueueContext></u:XResponse></s:Body></s:Envelope>`,
            'X',
        );
        assert.equal(r.QueueContext, queue);
    });

    test('detectLocalAddress for loopback', async () => {
        assert.equal(await detectLocalAddress('127.0.0.1'), '127.0.0.1');
    });
});

describe('UpnpClient against the mock', () => {
    let mock;
    before(async () => {
        mock = await createMockWiim();
    });
    after(async () => {
        await mock.close();
    });

    const clients = [];
    function client(extra = {}) {
        const c = new UpnpClient({host: '127.0.0.1', port: mock.upnpPort, callbackHost: '127.0.0.1', ...extra});
        clients.push(c);
        return c;
    }
    afterEach(async () => {
        mock.options.notify = true;
        mock.options.failSubscribe = false;
        mock.options.renewStatus = 200;
        await Promise.all(clients.splice(0).map((c) => c.stop()));
    });

    test('describe, GetInfoEx, GetKeyMapping', async () => {
        const upnp = client();
        const d = await upnp.describe();
        assert.equal(d.model, 'WiiM Pro');
        assert.ok(d.services.AVTransport && d.services.RenderingControl && d.services.PlayQueue);
        mock.setTrack({title: 'Song', artist: 'Artist', album: 'Album', uri: 'http://x/s.flac'});
        mock.setStatus('play');
        const info = await upnp.getInfoEx();
        assert.equal(info.transportState, 'PLAYING');
        assert.equal(info.duration, '0:03:25');
        assert.match(info.metadata, /<dc:title>Song<\/dc:title>/);
        assert.equal(info.volume, '30');
        const mapping = await upnp.getKeyMapping();
        assert.equal(mapping.maxNumber, 20);
        assert.equal(mapping.presets.length, 2);
        assert.equal(mapping.presets[1].name, 'Jazz');
        await assert.rejects(upnp.action('AVTransport', 'Nope'), (err) => err.code === 'ESOAP');
        await upnp.stop();
    });

    test('subscribe: initial event, state events, unsubscribe on stop', async () => {
        const upnp = client();
        await upnp.describe();
        const events = [];
        upnp.on('event', (e) => events.push(e));
        // register the waiters before subscribing: the initial events arrive right after SUBSCRIBE
        const initialRc = once(upnp, 'event', (e) => e.service === 'RenderingControl');
        const initialAvt = once(upnp, 'event', (e) => e.service === 'AVTransport' && e.variables.TransportState);
        await upnp.subscribe(['AVTransport', 'RenderingControl']);
        assert.ok(upnp.subscribed);
        await initialRc;
        await initialAvt;
        const initial = events.find((e) => e.service === 'AVTransport');
        assert.equal(initial.variables.TransportState, 'PLAYING');
        assert.match(initial.variables.CurrentTrackMetaData, /Song/);
        const volumeEvent = once(upnp, 'event', (e) => e.variables.Volume === '55');
        mock.setVolume(55);
        await volumeEvent;
        const unsub = once(mock.events, 'unsubscribe');
        await upnp.stop();
        await unsub;
        assert.equal(mock.subscriptions.size, 0);
        assert.equal(upnp.subscribed, false);
    });

    test('renewal failure (412) → lost → fresh subscription', async () => {
        const upnp = client({subscriptionTimeout: 61, timers: undefined});
        // renew at timeout-60 → min 30 s in production; shorten via a tiny timeout header on the mock side is
        // not possible, so drive renew() directly
        await upnp.describe();
        await upnp.subscribe(['AVTransport']);
        await once(upnp, 'event');
        const firstSid = upnp.subscriptions.get('AVTransport').sid;
        mock.options.renewStatus = 412;
        const lost = once(upnp, 'lost');
        await upnp.renew('AVTransport');
        const info = await lost;
        assert.equal(info.service, 'AVTransport');
        assert.equal(info.error.code, 'ERENEW');
        assert.equal(info.retryIn, 2);
        mock.options.renewStatus = 200;
        const resubscribed = await once(upnp, 'subscribed', undefined, 4000);
        assert.notEqual(resubscribed.sid, firstSid);
        await once(upnp, 'event');
        await upnp.stop();
    });

    test('no initial notify → ENOTIFY lost with long backoff', async () => {
        const upnp = client({initialNotifyTimeout: 200});
        await upnp.describe();
        mock.options.notify = false;
        const lost = once(upnp, 'lost');
        await upnp.subscribe(['AVTransport']);
        const info = await lost;
        assert.equal(info.error.code, 'ENOTIFY');
        assert.match(info.error.message, /callback/);
        mock.options.notify = true;
        await upnp.stop();
    });

    test('subscribe failure retries with backoff', async () => {
        const upnp = client();
        await upnp.describe();
        mock.options.failSubscribe = true;
        const lost = once(upnp, 'lost');
        await upnp.subscribe(['AVTransport']);
        const info = await lost;
        assert.equal(info.error.code, 'ESUBSCRIBE');
        mock.options.failSubscribe = false;
        await once(upnp, 'subscribed', undefined, 4000);
        await upnp.stop();
    });

    test('resubscribe drops and renews every subscription', async () => {
        const upnp = client();
        await upnp.describe();
        await upnp.subscribe(['AVTransport']);
        await once(upnp, 'event');
        const first = upnp.subscriptions.get('AVTransport').sid;
        const lost = once(upnp, 'lost');
        upnp.resubscribe('test');
        assert.equal((await lost).error.code, 'ERESUBSCRIBE');
        const again = await once(upnp, 'subscribed', undefined, 4000);
        assert.notEqual(again.sid, first);
        await upnp.stop();
        await wait(20);
    });
});
