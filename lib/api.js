/**
 * WiiM / LinkPlay HTTP API client: https://<ip>/httpapi.asp?command=<cmd>
 *
 * - GET only (also for setters), self-signed certificate → TLS verification off.
 * - Getters answer JSON with every number as a string, setters mostly a bare "OK",
 *   some commands {"status":"OK"|"Failed"} or plain words.
 * - Title/Artist/Album in getPlayerStatus are hex-encoded UTF-8.
 * - Requests are serialised per device (one socket, one in flight).
 */

import http from 'node:http';
import https from 'node:https';

export class ApiError extends Error {
    constructor(code, message, extra = {}) {
        super(message);
        this.name = 'ApiError';
        this.code = code;
        Object.assign(this, extra);
    }
}

/** Decode a LinkPlay hex string (UTF-8); returns the input when it is not hex. */
export function decodeHex(value) {
    if (typeof value !== 'string' || value.length === 0 || value.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(value)) {
        return value;
    }
    try {
        const decoded = Buffer.from(value, 'hex').toString('utf8');
        return decoded.includes('�') ? value : decoded;
    } catch {
        return value;
    }
}

/** Encode a string as LinkPlay hex (for hex_playlist and friends). */
export function encodeHex(value) {
    return Buffer.from(String(value), 'utf8').toString('hex');
}

/** Normalise a raw response body: JSON when it looks like JSON, otherwise the trimmed string. */
export function parseResponse(body) {
    const text = String(body).trim();
    if (text.startsWith('{') || text.startsWith('[')) {
        try {
            return JSON.parse(text);
        } catch {
            return text;
        }
    }
    return text;
}

function num(value, fallback = 0) {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
}

/** Normalise getPlayerStatus: numbers as numbers, hex strings decoded. */
export function normalizePlayerStatus(raw) {
    if (!raw || typeof raw !== 'object') {
        throw new ApiError('EFORMAT', 'getPlayerStatus: unexpected response ' + JSON.stringify(raw));
    }
    return {
        status: String(raw.status || ''),
        mode: num(raw.mode),
        loop: num(raw.loop),
        eq: num(raw.eq),
        curpos: num(raw.curpos),
        totlen: num(raw.totlen),
        plicount: num(raw.plicount),
        plicurr: num(raw.plicurr),
        vol: num(raw.vol),
        mute: num(raw.mute) === 1,
        type: num(raw.type),
        title: raw.Title === undefined ? undefined : decodeHex(String(raw.Title)),
        artist: raw.Artist === undefined ? undefined : decodeHex(String(raw.Artist)),
        album: raw.Album === undefined ? undefined : decodeHex(String(raw.Album)),
    };
}

/** Normalise getMetaInfo: returns null when the device has no metadata. */
export function normalizeMetaInfo(raw) {
    const meta = raw && typeof raw === 'object' && raw.metaData;
    if (!meta || typeof meta !== 'object') {
        return null;
    }
    const str = (v) => (v === undefined || v === null || v === 'unknow' || v === 'unknown' ? '' : String(v));
    const int = (v) => (v === undefined || v === null || v === '' || v === 'unknow' ? null : num(v, null));
    return {
        title: str(meta.title),
        artist: str(meta.artist),
        album: str(meta.album),
        albumArt: str(meta.albumArtURI),
        sampleRate: int(meta.sampleRate),
        bitDepth: int(meta.bitDepth),
        bitrate: int(meta.bitRate),
    };
}

function unknow(value) {
    return value === undefined || value === null || value === 'unknow' || value === 'unknown' ? '' : String(value);
}

/** Normalise getPresetInfo → [{number, name, url, source, pic}] */
export function normalizePresetInfo(raw) {
    const list = raw && Array.isArray(raw.preset_list) ? raw.preset_list : [];
    return list
        .map((p) => ({
            number: num(p.number),
            name: String(p.name || ''),
            url: unknow(p.url),
            source: String(p.source || ''),
            pic: unknow(p.picurl),
        }))
        .filter((p) => p.number > 0);
}

/** Normalise multiroom:getSlaveList → [{name, ip, uuid, version}] */
export function normalizeSlaveList(raw) {
    const list = raw && Array.isArray(raw.slave_list) ? raw.slave_list : [];
    return list.map((s) => ({
        name: decodeHex(String(s.name || '')),
        ip: String(s.ip || ''),
        uuid: String(s.uuid || ''),
        version: String(s.version || ''),
    }));
}

export class HttpApi {
    /**
     * @param {object} options
     * @param {string} options.baseUrl e.g. https://192.168.1.30 (http:// for non-WiiM LinkPlay devices)
     * @param {number} [options.timeout] per request, ms
     * @param {object} [options.log] logger with debug()
     */
    constructor({baseUrl, timeout = 10000, log}) {
        this.baseUrl = String(baseUrl).replace(/\/+$/, '');
        this.timeout = timeout;
        this.log = log;
        const secure = this.baseUrl.startsWith('https:');
        this.transport = secure ? https : http;
        this.agent = new this.transport.Agent({
            keepAlive: true,
            maxSockets: 1,
            ...(secure && {rejectUnauthorized: false}),
        });
        this.queue = Promise.resolve();
    }

    /** Send one raw command; resolves with the normalised response (string or object). */
    command(cmd) {
        const run = () => this.request(cmd);
        const result = this.queue.then(run, run);
        this.queue = result.catch(() => {});
        return result;
    }

    request(cmd) {
        const url = `${this.baseUrl}/httpapi.asp?command=${encodeURIComponent(cmd)}`;
        if (this.log) {
            this.log.debug('api >', cmd);
        }
        return new Promise((resolve, reject) => {
            const req = this.transport.get(url, {agent: this.agent, timeout: this.timeout}, (res) => {
                const chunks = [];
                res.on('data', (c) => chunks.push(c));
                res.on('end', () => {
                    const body = Buffer.concat(chunks).toString('utf8');
                    if (this.log) {
                        this.log.debug('api <', cmd, body.length > 500 ? body.slice(0, 500) + '…' : body);
                    }
                    if (res.statusCode !== 200) {
                        reject(new ApiError('EHTTP', `${cmd}: http ${res.statusCode}`, {statusCode: res.statusCode}));
                        return;
                    }
                    const parsed = parseResponse(body);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.status === 'Failed') {
                        reject(new ApiError('EFAILED', `${cmd}: device answered "Failed"`, {response: parsed}));
                        return;
                    }
                    if (parsed === 'unknown command' || parsed === 'Unknown command') {
                        reject(new ApiError('EUNKNOWN', `${cmd}: unknown command`, {response: parsed}));
                        return;
                    }
                    resolve(parsed);
                });
                res.on('error', (err) => reject(wrap(cmd, err)));
            });
            req.on('timeout', () => {
                req.destroy(new ApiError('ETIMEDOUT', `${cmd}: timeout after ${this.timeout} ms`));
            });
            req.on('error', (err) => reject(wrap(cmd, err)));
        });
    }

    async playerStatus() {
        return normalizePlayerStatus(await this.command('getPlayerStatus'));
    }

    async statusEx() {
        const raw = await this.command('getStatusEx');
        if (!raw || typeof raw !== 'object') {
            throw new ApiError('EFORMAT', 'getStatusEx: unexpected response ' + JSON.stringify(raw));
        }
        return raw;
    }

    async metaInfo() {
        try {
            return normalizeMetaInfo(await this.command('getMetaInfo'));
        } catch (err) {
            if (err.code === 'EUNKNOWN' || err.code === 'EFAILED') {
                return null;
            }
            throw err;
        }
    }

    async presetInfo() {
        return normalizePresetInfo(await this.command('getPresetInfo'));
    }

    async slaveList() {
        return normalizeSlaveList(await this.command('multiroom:getSlaveList'));
    }

    setPlayerCmd(...parts) {
        return this.command(['setPlayerCmd', ...parts].join(':'));
    }

    close() {
        this.agent.destroy();
    }
}

function wrap(cmd, err) {
    if (err instanceof ApiError) {
        return err;
    }
    const code = ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'ECONNRESET', 'EAI_AGAIN'].includes(
        err.code,
    )
        ? 'ECONNFAILED'
        : err.code === 'ETIMEDOUT'
          ? 'ETIMEDOUT'
          : 'EREQUEST';
    return new ApiError(code, `${cmd}: ${err.message}`, {cause: err});
}
