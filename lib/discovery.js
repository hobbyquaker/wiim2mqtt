/**
 * Finding the WiiM (core B-2).
 *
 * A WiiM is a UPnP MediaRenderer, so it answers an SSDP M-SEARCH — with `SERVER: Linux` and
 * nothing else that would identify it. What identifies it is the description the answer points
 * at: `description.xml` on port 49152 names LinkPlay as the manufacturer and the model as
 * "WiiM Pro Plus Receiver", along with the name the device was given in the app.
 *
 * So SSDP finds the candidates, the description is the proof, and the port makes an address
 * given with --discover-address checkable without any multicast.
 */

import http from 'node:http';
import {parseDescription} from './upnp.js';

export const MEDIARENDERER_ST = 'urn:schemas-upnp-org:device:MediaRenderer:1';
export const DESCRIPTION_PORT = 49152;

/** Is this description a WiiM (or another LinkPlay renderer)? */
export function isWiim(description = {}) {
    const haystack = [description.manufacturer, description.model, description.friendlyName].filter(Boolean).join(' ');
    return /linkplay|wiim/i.test(haystack);
}

/** GET a description.xml (small, plain http, no redirects). */
function fetchXml(url, timeout = 4000) {
    return new Promise((resolve, reject) => {
        const request = http.get(url, {timeout}, (response) => {
            const chunks = [];
            response.on('data', (chunk) => chunks.push(chunk));
            response.on('end', () =>
                resolve({status: response.statusCode, body: Buffer.concat(chunks).toString('utf8')}),
            );
            response.on('error', reject);
        });
        request.on('timeout', () => request.destroy(new Error('timeout')));
        request.on('error', reject);
    });
}

/**
 * Read the device description of a candidate and keep it only if a WiiM answers.
 * Returns the fields for the `--discover` line, or null — which drops the candidate, so the
 * neighbour's smart TV does not get reported as a speaker.
 *
 * @param {string} address
 * @param {{location?: string}} [entry] the SSDP answer, whose LOCATION points at the description
 */
export async function probeDescription(address, entry = {}, {fetch = fetchXml} = {}) {
    const url = entry.location || `http://${address}:${DESCRIPTION_PORT}/description.xml`;
    let response;
    try {
        response = await fetch(url);
    } catch {
        return null; // unreachable, or not http
    }
    if (!response || response.status !== 200 || !response.body) {
        return null;
    }
    let description;
    try {
        description = parseDescription(response.body, url);
    } catch {
        return null; // xml that is not a upnp description
    }
    if (!isWiim(description)) {
        return null;
    }
    return {
        name: description.friendlyName,
        model: description.model,
        ...(description.udn && {udn: description.udn}),
    };
}

/** The hint `--discover` and `--address auto` scan with. */
export function discoveryHint() {
    return {
        ssdp: {st: MEDIARENDERER_ST},
        // lets an address given with --discover-address be checked without multicast
        ports: {upnp: DESCRIPTION_PORT},
        probe: (address, entry) => probeDescription(address, entry),
    };
}
