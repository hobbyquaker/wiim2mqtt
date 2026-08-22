/**
 * Pure parsers for UPnP event payloads and track metadata as WiiM/LinkPlay devices send them.
 *
 * - GENA NOTIFY bodies: <e:propertyset><e:property><LastChange>…</LastChange></e:property>…
 * - LastChange: <Event><InstanceID val="0"><TransportState val="PLAYING"/>…</InstanceID></Event>
 * - Metadata: DIDL-Lite XML (dc:/upnp:/song: elements) or, on some firmware, JSON.
 *
 * Lenient on purpose: firmware 4.8.611135–4.8.612733 emitted song:* elements without a
 * namespace declaration and titles may contain bare '&'.
 */

import {XMLParser} from 'fast-xml-parser';

const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    ignoreDeclaration: true,
    removeNSPrefix: false,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    processEntities: true,
    htmlEntities: true,
    isArray: (name) => name === 'e:property' || name === 'property' || name === 'item' || name === 'res',
});

/** Escape bare '&' that would break XML parsing; keep well-formed entities. */
export function sanitizeXml(text) {
    return String(text).replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;');
}

function unescape(text) {
    return String(text)
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
        .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)))
        .replace(/&amp;/g, '&');
}

/** Find the first child whose local name (without namespace prefix) matches. */
function local(obj, name) {
    if (!obj || typeof obj !== 'object') {
        return undefined;
    }
    for (const key of Object.keys(obj)) {
        const idx = key.indexOf(':');
        if ((idx === -1 ? key : key.slice(idx + 1)) === name) {
            return obj[key];
        }
    }
    return undefined;
}

function textOf(value) {
    if (value === undefined || value === null) {
        return undefined;
    }
    if (Array.isArray(value)) {
        return textOf(value[0]);
    }
    if (typeof value === 'object') {
        return value['#text'] === undefined ? undefined : String(value['#text']);
    }
    return String(value);
}

function safeParse(xml) {
    try {
        return parser.parse(xml);
    } catch {
        try {
            return parser.parse(sanitizeXml(xml));
        } catch {
            return undefined;
        }
    }
}

/**
 * Parse a GENA NOTIFY body into {variable: value} (values are strings; LastChange stays
 * a string for parseLastChange).
 */
export function parsePropertySet(xml) {
    const doc = safeParse(xml);
    const set = local(doc, 'propertyset');
    const props = local(set, 'property');
    const result = {};
    for (const prop of Array.isArray(props) ? props : props ? [props] : []) {
        for (const [key, value] of Object.entries(prop)) {
            const name = key.includes(':') ? key.slice(key.indexOf(':') + 1) : key;
            const text = textOf(value);
            result[name] = text === undefined ? '' : text;
        }
    }
    return result;
}

/**
 * Parse an AVTransport / RenderingControl LastChange document into {Variable: value}.
 * RenderingControl channel variables (Volume, Mute) only keep channel "Master".
 * The misspelled LoopMpde is aliased to LoopMode.
 */
export function parseLastChange(xml) {
    const doc = safeParse(String(xml));
    const event = local(doc, 'Event');
    const instance = local(event, 'InstanceID');
    const inst = Array.isArray(instance) ? instance[0] : instance;
    const result = {};
    if (!inst || typeof inst !== 'object') {
        return result;
    }
    for (const [key, raw] of Object.entries(inst)) {
        if (key === 'val' || key === '#text') {
            continue;
        }
        const name = key.includes(':') ? key.slice(key.indexOf(':') + 1) : key;
        const entries = Array.isArray(raw) ? raw : [raw];
        for (const entry of entries) {
            if (!entry || typeof entry !== 'object') {
                continue;
            }
            if (entry.channel !== undefined && entry.channel !== 'Master') {
                continue;
            }
            if (entry.val === undefined) {
                continue;
            }
            result[name === 'LoopMpde' ? 'LoopMode' : name] = String(entry.val);
        }
    }
    return result;
}

const EMPTY_TRACK = Object.freeze({
    title: '',
    artist: '',
    album: '',
    albumArt: '',
    quality: '',
    sampleRate: null,
    bitDepth: null,
    bitrate: null,
    originSource: '',
    duration: null,
    uri: '',
});

/** DIDL res@duration: H:MM:SS per spec, but WiiM sends plain milliseconds ("205000"). */
export function parseResDuration(value) {
    if (value !== undefined && value !== null && /^\d+$/.test(String(value).trim())) {
        return Math.round(Number(value) / 1000);
    }
    return parseDuration(value);
}

/** "0:03:25.000" / "03:25" / "205" → seconds (integer) or null */
export function parseDuration(value) {
    if (value === undefined || value === null || value === '') {
        return null;
    }
    const text = String(value).trim();
    if (/^\d+$/.test(text)) {
        return Number(text);
    }
    const parts = text.split(':').map((p) => Number(p));
    if (parts.some((p) => !Number.isFinite(p))) {
        return null;
    }
    let seconds = 0;
    for (const part of parts) {
        seconds = seconds * 60 + part;
    }
    return Math.round(seconds);
}

function intOrNull(value) {
    if (value === undefined || value === null || value === '') {
        return null;
    }
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
}

/**
 * Parse track metadata (DIDL-Lite XML or JSON) into a normalised track object.
 * Returns null for empty / NOT_IMPLEMENTED metadata.
 */
export function parseMetadata(input) {
    if (input === undefined || input === null) {
        return null;
    }
    const text = String(input).trim();
    if (text === '' || text === 'NOT_IMPLEMENTED') {
        return null;
    }
    if (text.startsWith('{')) {
        try {
            return fromJson(JSON.parse(text));
        } catch {
            return null;
        }
    }
    const doc = safeParse(unescapeIfEscaped(text));
    const didl = local(doc, 'DIDL-Lite');
    let item = local(didl, 'item');
    if (Array.isArray(item)) {
        item = item[0];
    }
    if (!item || typeof item !== 'object') {
        return null;
    }
    const get = (name) => {
        const v = textOf(local(item, name));
        return v === undefined ? '' : unescape(v);
    };
    const resList = local(item, 'res');
    const res = Array.isArray(resList) ? resList[0] : resList;
    const resText = textOf(res);
    const resDuration = res && typeof res === 'object' ? res.duration : undefined;
    return {
        ...EMPTY_TRACK,
        title: get('title'),
        artist: get('artist') || get('creator'),
        album: get('album'),
        albumArt: get('albumArtURI'),
        quality: get('actualQuality') || get('quality'),
        sampleRate: intOrNull(get('rate_hz')),
        bitDepth: intOrNull(get('format_s')),
        bitrate: intOrNull(get('bitrate')),
        originSource: get('originSource'),
        duration: parseResDuration(resDuration),
        uri: resText === undefined ? '' : unescape(resText),
    };
}

/** LastChange values arrive XML-escaped inside the attribute; fast-xml-parser already unescapes attributes. */
function unescapeIfEscaped(text) {
    return text.startsWith('&lt;') ? unescape(text) : text;
}

function fromJson(obj) {
    if (!obj || typeof obj !== 'object') {
        return null;
    }
    const pick = (...keys) => {
        for (const key of keys) {
            if (obj[key] !== undefined && obj[key] !== null && obj[key] !== '') {
                return String(obj[key]);
            }
        }
        return '';
    };
    return {
        ...EMPTY_TRACK,
        title: pick('title', 'dc:title', 'Title'),
        artist: pick('artist', 'upnp:artist', 'dc:creator', 'creator', 'Artist'),
        album: pick('album', 'upnp:album', 'Album'),
        albumArt: pick('albumArtURI', 'upnp:albumArtURI', 'albumArtUri', 'albumart', 'cover'),
        quality: pick('actualQuality', 'song:actualQuality', 'quality'),
        sampleRate: intOrNull(pick('rate_hz', 'song:rate_hz', 'sampleRate')),
        bitDepth: intOrNull(pick('format_s', 'song:format_s', 'bitDepth')),
        bitrate: intOrNull(pick('bitrate', 'song:bitrate', 'bitRate')),
        originSource: pick('originSource', 'song:originSource'),
        duration: parseDuration(pick('duration')),
        uri: pick('res', 'uri', 'url'),
    };
}

export {EMPTY_TRACK};
