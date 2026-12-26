import {test, describe} from 'node:test';
import assert from 'node:assert/strict';

import {parsePropertySet, parseLastChange, parseMetadata, parseDuration, sanitizeXml} from '../lib/didl.js';

const DIDL =
    '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/" xmlns:song="www.wiimu.com/song/">' +
    '<item id="0" parentID="0" restricted="1">' +
    '<dc:title>Blue &amp; Green</dc:title><dc:creator>Creator</dc:creator><upnp:artist>The Artist</upnp:artist><upnp:album>An Album</upnp:album>' +
    '<upnp:albumArtURI>https://i.scdn.co/image/abc</upnp:albumArtURI>' +
    '<song:actualQuality>LOSSLESS</song:actualQuality><song:rate_hz>44100</song:rate_hz><song:format_s>16</song:format_s><song:bitrate>1411</song:bitrate><song:originSource>Tidal</song:originSource>' +
    '<res protocolInfo="http-get:*:audio/flac:*" duration="0:03:25.000">http://stream.example/track.flac</res>' +
    '</item></DIDL-Lite>';

function escape(text) {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

describe('parseDuration', () => {
    test('formats', () => {
        assert.equal(parseDuration('0:03:25.000'), 205);
        assert.equal(parseDuration('03:25'), 205);
        assert.equal(parseDuration('205'), 205);
        assert.equal(parseDuration('NOT_IMPLEMENTED'), null);
        assert.equal(parseDuration(''), null);
        assert.equal(parseDuration(undefined), null);
    });
});

describe('parseMetadata', () => {
    test('DIDL-Lite with song extensions', () => {
        const t = parseMetadata(DIDL);
        assert.equal(t.title, 'Blue & Green');
        assert.equal(t.artist, 'The Artist');
        assert.equal(t.album, 'An Album');
        assert.equal(t.albumArt, 'https://i.scdn.co/image/abc');
        assert.equal(t.quality, 'LOSSLESS');
        assert.equal(t.sampleRate, 44100);
        assert.equal(t.bitDepth, 16);
        assert.equal(t.bitrate, 1411);
        assert.equal(t.originSource, 'Tidal');
        assert.equal(t.duration, 205);
        assert.equal(t.uri, 'http://stream.example/track.flac');
    });

    test('falls back to dc:creator, empty fields, escaped input', () => {
        const xml = DIDL.replace('<upnp:artist>The Artist</upnp:artist>', '');
        assert.equal(parseMetadata(xml).artist, 'Creator');
        assert.equal(parseMetadata(escape(DIDL)).title, 'Blue & Green');
        assert.equal(parseMetadata(''), null);
        assert.equal(parseMetadata('NOT_IMPLEMENTED'), null);
        assert.equal(parseMetadata('<DIDL-Lite/>'), null);
    });

    test('song: elements without namespace declaration (fw 4.8.61x) and bare ampersands', () => {
        const broken = DIDL.replace(' xmlns:song="www.wiimu.com/song/"', '').replace('Blue &amp; Green', 'Tom & Jerry');
        const t = parseMetadata(broken);
        assert.equal(t.title, 'Tom & Jerry');
        assert.equal(t.sampleRate, 44100);
        assert.equal(t.quality, 'LOSSLESS');
    });

    test('numeric and named entities, umlauts, emoji and digits in titles', () => {
        const title = (text) => parseMetadata(DIDL.replace('Blue &amp; Green', text)).title;
        assert.equal(title('Don&#39;t &#x22;Stop&#x22;'), 'Don\'t "Stop"');
        assert.equal(title('&copy; 2020 &#128512;'), '© 2020 😀');
        assert.equal(title('Für Elise 🎵'), 'Für Elise 🎵');
        assert.equal(title('&unknown; x'), '&unknown; x');
        assert.equal(title('007'), '007');
        assert.equal(title('1e5'), '1e5');
        assert.equal(title('true'), 'true');
    });

    test('json metadata', () => {
        const t = parseMetadata(
            JSON.stringify({title: 'J', artist: 'A', album: 'B', albumArtURI: 'u', 'song:rate_hz': '48000'}),
        );
        assert.equal(t.title, 'J');
        assert.equal(t.artist, 'A');
        assert.equal(t.sampleRate, 48000);
        assert.equal(t.bitDepth, null);
    });
});

describe('LastChange / propertyset', () => {
    const lastChange =
        '<Event xmlns="urn:schemas-upnp-org:metadata-1-0/AVT/"><InstanceID val="0">' +
        '<TransportState val="PLAYING"/><CurrentTrackMetaData val="' +
        escape(DIDL) +
        '"/><LoopMpde val="2"/><RelativeTimePosition val="0:00:10"/></InstanceID></Event>';
    const propertySet =
        '<?xml version="1.0"?><e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><LastChange>' +
        escape(lastChange) +
        '</LastChange></e:property></e:propertyset>';

    test('propertyset with LastChange', () => {
        const vars = parsePropertySet(propertySet);
        assert.ok(vars.LastChange.startsWith('<Event'));
        const lc = parseLastChange(vars.LastChange);
        assert.equal(lc.TransportState, 'PLAYING');
        assert.equal(lc.LoopMode, '2');
        assert.equal(lc.RelativeTimePosition, '0:00:10');
        assert.equal(parseMetadata(lc.CurrentTrackMetaData).title, 'Blue & Green');
    });

    test('LastChange → escaped metadata keeps entities through every nesting level', () => {
        const didl = DIDL.replace('Blue &amp; Green', 'Tom &amp; Jerry&#39;s').replace(
            'https://i.scdn.co/image/abc',
            'http://10.0.0.2/art?a=1&amp;b=2',
        );
        const event = `<Event><InstanceID val="0"><CurrentTrackMetaData val="${escape(didl)}"/></InstanceID></Event>`;
        const vars = parsePropertySet(
            `<e:propertyset xmlns:e="e"><e:property><LastChange>${escape(event)}</LastChange></e:property></e:propertyset>`,
        );
        assert.equal(vars.LastChange, event);
        const lc = parseLastChange(vars.LastChange);
        assert.equal(lc.CurrentTrackMetaData, didl);
        const track = parseMetadata(lc.CurrentTrackMetaData);
        assert.equal(track.title, "Tom & Jerry's");
        assert.equal(track.albumArt, 'http://10.0.0.2/art?a=1&b=2');
    });

    test('RenderingControl keeps the Master channel only', () => {
        const lc = parseLastChange(
            '<Event xmlns="urn:schemas-upnp-org:metadata-1-0/RCS/"><InstanceID val="0"><Volume channel="Master" val="42"/><Volume channel="LF" val="1"/><Mute channel="Master" val="0"/></InstanceID></Event>',
        );
        assert.deepEqual(lc, {Volume: '42', Mute: '0'});
    });

    test('plain variables without LastChange', () => {
        const vars = parsePropertySet(
            '<e:propertyset xmlns:e="urn:schemas-upnp-org:event-1-0"><e:property><PlayQueueState>1</PlayQueueState></e:property><e:property><Empty></Empty></e:property></e:propertyset>',
        );
        assert.deepEqual(vars, {PlayQueueState: '1', Empty: ''});
    });

    test('garbage does not throw', () => {
        assert.deepEqual(parseLastChange('<<<'), {});
        assert.deepEqual(parsePropertySet('nope'), {});
    });

    test('sanitizeXml', () => {
        assert.equal(sanitizeXml('a & b &amp; c &#38; d &lt;'), 'a &amp; b &amp; c &#38; d &lt;');
    });
});
