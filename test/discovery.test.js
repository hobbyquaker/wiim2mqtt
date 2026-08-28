/**
 * Finding the device (core B-2). The SSDP answer of a WiiM identifies nothing on its own
 * (`SERVER: Linux`), so the description it points at is what decides — these are the real bodies
 * of a WiiM Pro Plus and of a UPnP renderer that is not one.
 */

import {test, describe} from 'node:test';
import assert from 'node:assert/strict';

import {DESCRIPTION_PORT, MEDIARENDERER_ST, discoveryHint, isWiim, probeDescription} from '../lib/discovery.js';

/** The WiiM's description.xml, shortened to what discovery reads. */
const WIIM_XML = `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
<device>
<deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
<friendlyName>Hobbyraum-WiiM</friendlyName>
<manufacturer>Linkplay Technology Inc.</manufacturer>
<modelDescription>WiiM Pro Plus Receiver</modelDescription>
<modelName>WiiM Pro Plus Receiver</modelName>
<UDN>uuid:FF98FCDE-3BE9-4748-4F08-ACF8FF98FCDE</UDN>
<serviceList></serviceList>
</device>
</root>`;

/** Some other renderer answering the same M-SEARCH. */
const OTHER_XML = WIIM_XML.replace('Linkplay Technology Inc.', 'Sonos, Inc.')
    .replace(/WiiM Pro Plus Receiver/g, 'Sonos One')
    .replace('Hobbyraum-WiiM', 'Kitchen');

const ok = (body) => async () => ({status: 200, body});

describe('the hint', () => {
    test('searches for MediaRenderer and knows the description port', () => {
        const hint = discoveryHint();
        assert.equal(hint.ssdp.st, MEDIARENDERER_ST);
        assert.equal(hint.ports.upnp, DESCRIPTION_PORT);
        assert.equal(DESCRIPTION_PORT, 49152);
        assert.equal(typeof hint.probe, 'function');
    });
});

describe('isWiim', () => {
    test('LinkPlay is the maker of every WiiM', () => {
        assert.equal(isWiim({manufacturer: 'Linkplay Technology Inc.', model: 'WiiM Pro Plus Receiver'}), true);
        assert.equal(isWiim({manufacturer: 'Sonos, Inc.', model: 'Sonos One'}), false);
    });

    test('a rebranded model still says WiiM somewhere', () => {
        assert.equal(isWiim({manufacturer: 'Whoever', model: 'WiiM Amp'}), true);
        assert.equal(isWiim({friendlyName: 'Wohnzimmer WiiM'}), true);
    });

    test('an empty description is not a device', () => {
        assert.equal(isWiim({}), false);
        assert.equal(isWiim(), false);
    });
});

describe('probeDescription', () => {
    test('reads name, model and udn of a real WiiM answer', async () => {
        const found = await probeDescription('172.16.23.189', {}, {fetch: ok(WIIM_XML)});
        assert.deepEqual(found, {
            name: 'Hobbyraum-WiiM',
            model: 'WiiM Pro Plus Receiver',
            udn: 'uuid:FF98FCDE-3BE9-4748-4F08-ACF8FF98FCDE',
        });
    });

    test('follows the LOCATION of the ssdp answer when there is one', async () => {
        const asked = [];
        await probeDescription(
            '172.16.23.189',
            {location: 'http://172.16.23.189:49152/description.xml'},
            {
                fetch: async (url) => {
                    asked.push(url);
                    return {status: 200, body: WIIM_XML};
                },
            },
        );
        assert.deepEqual(asked, ['http://172.16.23.189:49152/description.xml']);
    });

    test('falls back to port 49152 for an address given with --discover-address', async () => {
        const asked = [];
        await probeDescription('10.0.0.7', undefined, {
            fetch: async (url) => {
                asked.push(url);
                return {status: 200, body: WIIM_XML};
            },
        });
        assert.deepEqual(asked, ['http://10.0.0.7:49152/description.xml']);
    });

    test('another renderer is dropped, not reported as a wiim', async () => {
        assert.equal(await probeDescription('10.0.0.8', {}, {fetch: ok(OTHER_XML)}), null);
    });

    test('an unreachable, empty or non-upnp answer is dropped', async () => {
        const boom = async () => {
            throw new Error('ECONNREFUSED');
        };
        assert.equal(await probeDescription('10.0.0.9', {}, {fetch: boom}), null);
        assert.equal(await probeDescription('10.0.0.9', {}, {fetch: async () => ({status: 404, body: ''})}), null);
        assert.equal(await probeDescription('10.0.0.9', {}, {fetch: ok('<html>not upnp</html>')}), null);
        assert.equal(await probeDescription('10.0.0.9', {}, {fetch: ok('')}), null);
    });
});
