# Roadmap & implementation spec — wiim2mqtt

MQTT interface for WiiM streamers (WiiM Pro first; Pro Plus / Mini / Amp / Ultra are
the same LinkPlay platform), following the
[mqtt-smarthome](https://github.com/mqtt-smarthome/mqtt-smarthome) architecture and the
`xyz2mqtt` fleet conventions of
[lgsb2mqtt](https://github.com/hobbyquaker/lgsb2mqtt) 1.0 (pilot) and
[lgtv2mqtt](https://github.com/hobbyquaker/lgtv2mqtt) 2.0 (template for the 0.1 code base).
Since **1.0.0** the shared part (config, MQTT, `{val, ts, lc}` payloads, `info` /
`maintenance` topics, discovery publishing, installer, logging) comes from
[mqtt-interfaces-core](https://github.com/hobbyquaker/mqtt-interfaces-core); this adapter is
left with the device protocol (`lib/api.js`, `lib/upnp.js`, `lib/didl.js`, `lib/device.js`),
the item table (`lib/commands.js`) and the entity map (`lib/hadiscovery.js`).

The **fleet-wide plan** and decisions D-1 … D-13 live in the mqtt-interfaces master roadmap
(mirrored in the [lgsb2mqtt ROADMAP](https://github.com/hobbyquaker/lgsb2mqtt/blob/master/ROADMAP.md));
lgtv2mqtt's are T-n, the core's C-n. This file uses **W-n** for wiim2mqtt decisions and
continues the fleet open-question numbering at **OQ-30+**. Status 2026-08-26: 1.0.0 (core
port) done; the remaining OQs (§6) are open.

Where §3 below still describes the 0.1 implementation of something the core now provides,
the core's README is authoritative; the affected sections carry a _1.0.0_ note.

Contents: 1 prior-art analysis · 2 device facts · 3 implementation spec · 4 decisions ·
5 milestones / build order · 6 open questions.

---

## 1. Analysis: prior art (`prior-art/`)

Three Node-RED flows plus a fork of `upnp-sub-mqtt` 3.3.1 running as a generic
UPnP→MQTT sidecar. Together they implement roughly what wiim2mqtt must do:

| concern                | prior art                                                                                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| state push             | `upnp-sub-mqtt` → `upnp/Hobbyraum-WiiM/AVTransport/*`, `.../RenderingControl/*` (retained)                                                                            |
| polling                | flow-1: `getPlayerStatus` every 5 s → `loop`, `curpos`, `totlen`, `plicount`, `plicurr`, `vendor`, `mode`, `status`                                                   |
| commands               | flow-3: `set/volume` → `setPlayerCmd:vol:n`, `set/preset` → `MCUKeyShortClick:n`, `set/cmd` → raw `httpapi.asp?command=…`; flow-1: prev/next/pause/resume, EQOn/EQOff |
| friendly topics        | flow-3 re-publishes `wiim/status/hobbyraum/{title,artist,creator,subtitle,albumArtURI,actualQuality,format_s,bitrate,rate_hz,volume,state,totlen,totlenTime,…}`       |
| position interpolation | flow-1: 1 s timer adds 1000 ms to `curpos` while playing → `elapsedPercent/Seconds/Time` (not retained)                                                               |
| album art              | flow-2: fetch `albumArtURI`, resize to 240 px with jimp, serve from Node-RED, publish the new URL                                                                     |
| TLS                    | http-request nodes with an "insecure" tls-config against `https://172.16.23.189`                                                                                      |

### Why it is unreliable — `upnp-sub-mqtt/app.js`

1. **Subscriptions die silently.** `error:resubscribe` (registered with `once`) calls
   `subscribe(path, usn, callback)` with the _already consumed_ `async.eachSeries`
   iterator callback; a failed re-subscribe is never retried nor reported. WiiM firmware
   answers renewals with `412 Precondition Failed` after minutes
   ([forum](https://forum.wiimhome.com/threads/upnp-event-error-412-precondition-failed.3440/)),
   so this path is hit routinely → retained topics freeze.
2. **No initial state.** GENA `LastChange` carries only deltas; after a restart nothing
   is published until the device changes something.
3. **No health signal.** No `connected`/LWT, no detection that events stopped (UPnP has
   no heartbeat — the official SDK and pywiim poll in parallel for this reason).
4. **Subscribes to every UPnP device on the LAN**, keyed by `friendlyName`; one bad
   device stalls the serial queue (60 s retry, one device at a time).
5. `uncaughtException` → `process.exit(1)`; the `exit` handler logs a stack trace on
   every shutdown.
6. Callback server binds the first non-internal IPv4 on a random port — fails in Docker
   bridge networks / WSL / multi-homed hosts, no override.
7. Only `LastChange` events parsed (PlayQueue / `commonevent` dropped), DIDL `res`
   discarded; the 4.8.x firmware's undeclared `song` namespace breaks strict parsers.
8. `mqtt` ^1.14 (2016), `async` ^1.5, callbacks, no tests.

### Node-RED flow issues

- 5 s polling is the only source for `loop/plicurr/mode/status` — duplicates UPnP
  `TransportState` with a different vocabulary and up to 5 s lag.
- Hex-encoded `Title/Artist/Album` from `getPlayerStatus` not decoded.
- Per-device hard-coded IP/topics in ~100 nodes — not reproducible for a second WiiM.

**Conclusion**: the split (UPnP for events, HTTP API for commands + missing fields) is
the right architecture — it is what Home Assistant's official `wiim` integration and
pywiim do. The implementation failed. wiim2mqtt absorbs both halves into one process
with a correct subscription lifecycle, seeding, health tracking and fallback polling.

---

## 2. Device facts (research summary, sources linked)

Sources: [HTTP API for WiiM Products v1.2](https://www.wiimhome.com/pdf/HTTP%20API%20for%20WiiM%20Products.pdf),
[Arylic LinkPlay HTTP API](https://developer.arylic.com/httpapi/),
[community command list](https://forum.wiimhome.com/threads/wiim-http-api-list.9985/),
[wiim-extended-http-api](https://github.com/DanBrezeanu/wiim-extended-http-api),
official [`wiim` Python SDK](https://github.com/Linkplay2020/wiim) (HA core `wiim`,
HA 2026.4, `local_push`), [pywiim](https://github.com/mjcumming/pywiim) /
[mjcumming/wiim](https://github.com/mjcumming/wiim) (HACS; hybrid events + adaptive
polling + health tracker), [python-linkplay](https://github.com/Velleman/python-linkplay),
[openHAB LinkPlay binding](https://community.openhab.org/t/linkplay-binding/161995),
[ioBroker.wiim](https://github.com/KaiIOB/ioBroker.wiim),
[denwilliams/wiim-mqtt](https://github.com/denwilliams/wiim-mqtt) (only other MQTT
bridge: polling-only, dormant).

### 2.1 HTTP API — `https://<ip>/httpapi.asp?command=<cmd>`

- GET only, also for setters. Self-signed certificate (same on all units) → TLS
  verification off. Port 80 closed on current WiiM firmware. Official SDK: 10 s timeout,
  no retries.
- Responses: JSON for getters (**all numbers as strings**), bare `OK` for most setters,
  `{"status":"OK"|"Failed"}` for EQ/reboot, plain words for `wlanGetConnectState`.
- `getPlayerStatus` → `status` (`play`/`pause`/`stop`/`loading`), `mode`, `loop`, `eq`,
  `curpos`/`totlen` (ms), `plicount`/`plicurr`, `vol`, `mute`, `type` (0 master,
  1 slave), `Title/Artist/Album` **hex-encoded UTF-8**.
- `getStatusEx` → `DeviceName`, `firmware`, `Release`, `project`, `hardware`, `uuid`,
  `upnp_uuid`, `MAC`, `apcli0`/`eth0`, `group` (0 master / 1 slave), `RSSI`,
  `VersionUpdate`/`NewVer`, `preset_key`, `EQ_support`, `volume_control`, …
- `getMetaInfo` → `metaData.{title, artist, album, albumArtURI, sampleRate, bitDepth,
bitRate}` (source-dependent; Spotify metadata **only** via UPnP).
- Setters: `setPlayerCmd:{play:<url>|pause|resume|onepause|stop|prev|next|seek:<s>|
vol:<0-100>|mute:<0|1>|loopmode:<n>|switchmode:<src>}`, `MCUKeyShortClick:<n>`
  (presets 1–12 documented; 20 on current firmware, `GetKeyMapping.MaxNumber`),
  `getPresetInfo`, `EQOn/EQOff/EQGetStat/EQGetList/EQLoad:<name>`,
  `getNewAudioOutputHardwareMode`/`setAudioOutputHardwareMode:<1|2|3>`, `reboot`,
  `setShutdown:<s>`, `getShutdown`, `LED_SWITCH_SET`, `setDeviceName`, `setMaxVolume`.
- Multiroom (community-verified, not in the WiiM PDF): join is sent to the **slave**
  (`ConnectMasterAp:JoinGroupMaster:eth<masterIP>:wifi0.0.0.0`), leave/kick to the
  **master** (`multiroom:SlaveKickout:<slaveIP>`, `multiroom:Ungroup`,
  `multiroom:getSlaveList` → `{slaves, slave_list:[{name, uuid, ip, …}]}`).
  `ConnectMasterAp:LeaveGroupMaster` on the slave does not stick.
- Three different loop/shuffle numberings — see §3.6.

### 2.2 UPnP — `http://<ip>:49152/description.xml`

- Services `AVTransport:1`, `RenderingControl:1`, proprietary
  `urn:schemas-wiimu-com:service:PlayQueue:1`.
- GENA `LastChange` variables: `TransportState`, `CurrentTrackMetaData` /
  `AVTransportURIMetaData` (DIDL-Lite **or JSON**; `dc:title`, `dc:creator`,
  `upnp:artist`, `upnp:album`, `upnp:albumArtURI`, `song:actualQuality`, `song:rate_hz`,
  `song:format_s` (bit depth), `song:bitrate`, `song:originSource`), `Volume`/`Mute`
  (channel Master), `LoopMode` (also misspelled `LoopMpde`), `RelativeTimePosition`/
  `CurrentTrackDuration` (only at track start), `PlaybackStorageMedium`
  (`RCA|BLUETOOTH|LINE-IN|OPTICAL|COAXIAL|HDMI`), `TrackSource`, `Slave` add/remove,
  RenderingControl `commonevent` (JSON; BT/output changes).
- Non-standard `AVTransport.GetInfoEx` → transport state + position + duration +
  metadata + loop mode in one call (preferred seed/poll).
- PlayQueue actions: `BrowseQueue`, `GetQueueIndex`, `PlayQueueWithIndex`,
  `Get/SetQueueLoopMode`, `GetKeyMapping` (presets with `Name/Source/PicUrl`,
  `MaxNumber`).
- Quirks: renewal `412` (re-SUBSCRIBE fresh), no heartbeat, callback must be reachable
  (host networking in Docker), firmware 4.8.611135–4.8.612733 emitted `song:` elements
  without namespace declaration (fixed 5.0.613551), bare `&` in titles.
- Discovery: mDNS `_linkplay._tcp.local.`, SSDP `LinkplayRenderer:1`/`MediaRenderer:1`.
  No other push channel exists (no websocket/webhook/MQTT on the device).

---

## 3. Implementation spec

### 3.1 Repository layout (core adapter skeleton, W-3 → W-18)

```
index.js            createAdapter() + the WiiM part: Device events → pubStatus, set dispatch, info extras
config.js           OPTIONS + check() on top of the core's parseConfig(); env prefix WIIM2MQTT_
lib/api.js          HttpApi — HTTPS client for httpapi.asp
lib/upnp.js         UpnpClient — description, SOAP actions, GENA subscriptions, listener
lib/didl.js         pure parsers: LastChange, DIDL-Lite/JSON metadata → normalised track
lib/device.js       Device — orchestrates api+upnp+poll+health → normalised state events
lib/commands.js     pure: set/<item> → api/upnp action; enum tables; validation; refresh targets
lib/hadiscovery.js  discoveryModel() (device block + entity map via the core's entity())
lib/install.js      core installer (createInstaller) + per-instance callback port (beforeStart)
test/*.test.js      node:test, one file per lib module + config schema + cli (spawns index.js)
scripts/mock-wiim.js fake WiiM (httpapi.asp + UPnP description/SOAP/GENA) for tests & e2e
scripts/dump.js     read-only dump of a real device (api + upnp) for issue reports
scripts/e2e.sh      mock-wiim + throwaway mosquitto smoke test
scripts/live.sh     run against a real device via a throwaway broker
Dockerfile, deploy.sh, .github/workflows/{ci,release}.yml, .github/release-notes.js,
eslint.config.js, AGENTS.md (+CLAUDE.md → @AGENTS.md), CHANGELOG.md, README.md, LICENSE
```

Dependencies (runtime): `mqtt-interfaces-core` ^0.6.1 (brings `mqtt`, `yargs`),
`fast-xml-parser` ^4 (lenient XML). Dev: eslint, prettier, `@eslint/js`, `globals`,
`eslint-config-prettier`. Node `^20.19 || ^22.12 || >=24`, `"type": "module"`.
`lib/payload.js`, `lib/log.js` and the hand-written installer of 0.1 are gone (core).

### 3.2 `config.js` — options

_1.0.0: the shared options (`mqtt-*`, `name`, `json-payloads` — now **on** by default,
`ha-*`, `maintenance`, `verbosity`, `install`/`uninstall`, `config-schema`) come from the
core; `address` is `demandOption`, `probe` is gone, the ranges are enforced by `check()`.
The table is the 0.1 design._

| option                           | alias         | type    | default                           | description                                                                              |
| -------------------------------- | ------------- | ------- | --------------------------------- | ---------------------------------------------------------------------------------------- |
| `address`                        | `-a`          | string  | _required_ (except `--uninstall`) | ip or hostname of the WiiM                                                               |
| `api-url`                        |               | string  | `https://<address>`               | base url of the http api (escape hatch for other LinkPlay devices, e.g. `http://ip`)     |
| `mqtt-url`                       | `-u`, `--url` | string  | `mqtt://localhost`                |                                                                                          |
| `mqtt-username`, `mqtt-password` |               | string  |                                   |                                                                                          |
| `name`                           | `-n`          | string  | `wiim`                            | instance name = topic prefix = client id = systemd instance                              |
| `json-payloads`                  |               | boolean | false                             | `{val, ts, lc}` (D-3)                                                                    |
| `ha-discovery`                   |               | boolean | true                              | `--no-ha-discovery` disables and clears (D-5)                                            |
| `ha-prefix`                      |               | string  | `homeassistant`                   |                                                                                          |
| `raw-set`                        |               | boolean | false                             | accept `set/cmd` with raw httpapi commands (unrestricted remote api!)                    |
| `upnp`                           |               | boolean | true                              | `--no-upnp` = polling only, no listener                                                  |
| `callback-host`                  |               | string  | auto                              | address the WiiM uses to reach the NOTIFY listener (Docker/WSL/multi-homed)              |
| `callback-port`                  |               | number  | 0 (ephemeral)                     | fixed listener port; `--install` writes a deterministic one (W-9)                        |
| `poll-interval`                  |               | number  | 1                                 | seconds; fast-poll cadence while playing when events are unhealthy or `--no-upnp` (W-11) |
| `position-interval`              |               | number  | 1                                 | seconds between `status/position` publishes while playing; 0 disables (W-5)              |
| `album-art-data`                 |               | boolean | false                             | also publish the cover image bytes on `status/album_art_data` (W-13)                     |
| `verbosity`                      | `-v`          | string  | `info`                            | error/warn/info/debug                                                                    |
| `install`, `uninstall`           |               | boolean |                                   | systemd template unit `wiim2mqtt@<name>`                                                 |
| `probe`                          |               | boolean |                                   | print `getStatusEx` essentials (name, model, firmware, uuid, mac, ip) as JSON and exit   |

Every option also as `WIIM2MQTT_<OPTION>`; the unprefixed `MQTT_URL`, `MQTT_USERNAME`,
`MQTT_PASSWORD`, `MQTT_TLS_CA` are the fallback (fleet B-3, via the core since 1.0.0).

### 3.3 `lib/api.js` — `HttpApi`

```js
new HttpApi({baseUrl, timeout = 10000, log})
api.command(cmd)           // → Promise<string | object>   raw normalised response
api.playerStatus()         // → {status, mode, loop, eq, curpos, totlen, plicount, plicurr, vol, mute, type, title, artist, album}
api.statusEx()             // → object (raw getStatusEx, strings)
api.metaInfo()             // → {title, artist, album, albumArtURI, sampleRate, bitDepth, bitRate} | null
api.presetInfo()           // → [{number, name, url, source, picurl}]
api.slaveList()            // → [{name, uuid, ip, version, …}]
api.setPlayerCmd(...parts) // → setPlayerCmd:a:b:c
```

Rules:

- One `https.Agent({rejectUnauthorized: false, keepAlive: true, maxSockets: 1})` per
  instance → requests are serialised per device; queue with the timeout applied per
  request. `--api-url http://…` uses `http`.
- `command=` value is `encodeURIComponent`-encoded; log `api > <cmd>` / `api < <body>`
  at `debug` (truncate bodies > 500 chars).
- Response normalisation: body trimmed; `OK` → `'OK'`; starts with `{`/`[` → JSON;
  `{"status":"Failed"}` → reject `ApiError('EFAILED')`; non-200 → `ApiError('EHTTP')`;
  timeout → `ETIMEDOUT`; socket errors → `ECONNFAILED` (errno in `cause`).
- `decodeHex(s)`: if `/^[0-9a-fA-F]+$/` and even length → `Buffer.from(s,'hex').toString('utf8')`,
  else return as is (`unknown` stays `unknown`). Numbers in `playerStatus()` converted
  with `Number()`.
- No retries inside `api.js`; the caller (Device) decides.

### 3.4 `lib/upnp.js` — `UpnpClient`

```js
new UpnpClient({host, port = 49152, callbackHost, callbackPort = 0, log})
await upnp.describe()                // GET /description.xml → {udn, friendlyName, model, services: {AVTransport: {controlURL, eventSubURL}, RenderingControl, PlayQueue}}
await upnp.action(service, name, args = {})   // SOAP POST, returns parsed response body object (strings)
await upnp.getInfoEx()               // AVTransport GetInfoEx {InstanceID: 0} → {transportState, position, duration, metadata, trackSource, loopMode, …}
await upnp.getKeyMapping()           // PlayQueue GetKeyMapping → {maxNumber, presets: [{number, name, source, picUrl}]}
await upnp.subscribe(['AVTransport', 'RenderingControl', 'PlayQueue'])
await upnp.unsubscribeAll()
upnp.on('event', {service, variables})   // variables = parsed LastChange vars (via lib/didl.js) or plain vars
upnp.on('subscribed' | 'renewed' | 'lost', {service, sid, error})
upnp.callbackUrl                     // http://<callbackHost>:<port>/notify/<service>
```

Subscription lifecycle (W-9):

- Listener: one `node:http` server bound to `0.0.0.0:<callbackPort>` (ephemeral if 0);
  `callbackHost` auto-detected by `dgram.createSocket('udp4').connect(1900, host)` →
  `socket.address().address` (no packet sent), overridable with `--callback-host`.
  Responds `200` to `NOTIFY`, parses `<e:propertyset>`; unknown SIDs → `412`, logged at
  `debug`.
- `SUBSCRIBE` with `CALLBACK: <url>`, `NT: upnp:event`, `TIMEOUT: Second-1800`.
  Renewal with `SID` at `min(timeout, 1800) - 60` s. Renewal failure (any non-200, incl.
  `412`, or network error) → emit `lost`, `UNSUBSCRIBE` best-effort, fresh `SUBSCRIBE`
  with backoff 2 s → 4 s → … → 60 s (cap). Success resets backoff and emits `subscribed`.
- Initial-event watchdog: GENA requires an initial NOTIFY with all evented variables
  right after SUBSCRIBE. If none arrives within **30 s**, emit `lost` with
  `ENOTIFY` (callback unreachable) → Device logs **one** `warn` naming
  `--callback-host/--callback-port`, runs polling-only, and keeps retrying the
  subscription with the same backoff (cap 5 min).
- Graceful shutdown: `UNSUBSCRIBE` all (2 s timeout), close listener.
- Error codes: `EDESCRIBE`, `ESOAP` (with UPnP `errorCode`/`errorDescription`),
  `ESUBSCRIBE`, `ENOTIFY`, `ETIMEDOUT`, `ECONNFAILED`.

### 3.5 `lib/didl.js` — parsers (pure, unit-tested against captured fixtures)

- `parseLastChange(xml)` → `{TransportState, CurrentTrackMetaData, …}` from the
  `<Event><InstanceID val="0"><X val="…"/>` structure; for RenderingControl keep only
  `channel="Master"` for `Volume`/`Mute`; `LoopMpde` aliased to `LoopMode`.
- `parseMetadata(str)` → `{title, artist, album, albumArt, quality, sampleRate,
bitDepth, bitrate, originSource, duration, uri}` from DIDL-Lite XML **or** JSON.
  `fast-xml-parser` with `removeNSPrefix: false` and `ignoreDeclaration`, then look up
  keys by local name (`*:title`) so undeclared `song:` prefixes and any prefix choice
  work; unescape HTML entities; tolerate bare `&` by pre-sanitising
  `&(?![a-zA-Z]+;|#\d+;)` → `&amp;`. Missing → `''`/`null`.
- `parseCommonEvent(json)` → `{bluetooth?, output?}` (best effort, logged at `debug`
  when unknown).

### 3.6 `lib/commands.js` — enum tables and `commandFor`

```js
export const PLAY_STATES =
  // http status → play_state
  {play: 'playing', pause: 'paused', stop: 'stopped', loading: 'loading', load: 'loading'};
export const TRANSPORT_STATES =
  // upnp TransportState → play_state
  {
    PLAYING: 'playing',
    PAUSED_PLAYBACK: 'paused',
    STOPPED: 'stopped',
    TRANSITIONING: 'loading',
    NO_MEDIA_PRESENT: 'stopped',
  };
export const SOURCES = [
  // mode → {name, switchmode?}; PlaybackStorageMedium → name
  {mode: 0, name: 'none'},
  {mode: 1, name: 'airplay'},
  {mode: 2, name: 'dlna'},
  {mode: 10, name: 'wifi', switchmode: 'wifi'}, // network / "wiimu" playlist, presets, URLs
  {mode: 11, name: 'usb', switchmode: 'udisk', medium: 'USB'},
  {mode: 16, name: 'sdcard'},
  {mode: 20, name: 'api'},
  {mode: 31, name: 'spotify'},
  {mode: 32, name: 'tidal'},
  {mode: 40, name: 'line_in', switchmode: 'line-in', medium: 'LINE-IN|RCA'},
  {mode: 41, name: 'bluetooth', switchmode: 'bluetooth', medium: 'BLUETOOTH'},
  {mode: 43, name: 'optical', switchmode: 'optical', medium: 'OPTICAL'},
  {mode: 99, name: 'multiroom'},
  // undocumented mode numbers (Amp/Ultra): learned from PlaybackStorageMedium, switchmode names from the community list
  {name: 'hdmi', switchmode: 'hdmi', medium: 'HDMI'},
  {name: 'coaxial', switchmode: 'coaxial', medium: 'COAXIAL'},
  {name: 'phono', switchmode: 'phono'},
];
export const LOOP = {
  // read value (getPlayerStatus.loop / UPnP LoopMode) → {repeat, shuffle}
  0: {repeat: 'all', shuffle: false},
  1: {repeat: 'one', shuffle: false},
  2: {repeat: 'all', shuffle: true},
  3: {repeat: 'off', shuffle: true},
  4: {repeat: 'off', shuffle: false},
  5: {repeat: 'one', shuffle: true},
};
export const LOOPMODE_SET = {
  // {repeat, shuffle} → setPlayerCmd:loopmode:<n>
  'all:false': -1,
  'one:false': 1,
  'all:true': 2,
  'off:true': 3,
  'off:false': 0,
  'one:true': 5,
};
export const OUTPUTS = {1: 'spdif', 2: 'line_out', 3: 'coaxial'}; // setAudioOutputHardwareMode; Ultra/Amp extras: OQ-35
```

`commandFor(item, value, state)` → `{api: 'setPlayerCmd:vol:12', verify: ['volume']}`
or `{upnp: ['PlayQueue', 'PlayQueueWithIndex', {...}]}` or `{error: 'reason'}`:

| `set/<item>`                              | payload                             | action                                                                                                  | verify (W-15)     |
| ----------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------- | ----------------- |
| `volume`                                  | 0–100 (`toVolume`)                  | `setPlayerCmd:vol:<n>`                                                                                  | `volume`          |
| `volume_up` / `volume_down`               | any / optional step (default 5)     | `setPlayerCmd:vol:<clamp(cur±step)>` (absolute; deterministic across firmware)                          | `volume`          |
| `mute`                                    | bool (`toBoolean`)                  | `setPlayerCmd:mute:<0                                                                                   | 1>`               | `mute`                                                                         |
| `play`                                    | empty / `true` → resume; url → play | `setPlayerCmd:resume` / `setPlayerCmd:play:<url>`                                                       | `play_state`      |
| `pause`, `stop`, `next`, `prev`, `toggle` | any                                 | `setPlayerCmd:pause                                                                                     | stop              | next                                                                           | prev         | onepause` | `play_state`/`title` |
| `play_state`                              | `playing                            | paused                                                                                                  | stopped`          | resume / pause / stop (HA-friendly alias)                                      | `play_state` |
| `seek`, `position`                        | seconds (or `mm:ss`)                | `setPlayerCmd:seek:<s>`                                                                                 | `position`        |
| `source`                                  | name from `source_list`             | `setPlayerCmd:switchmode:<switchmode>`; names without `switchmode` → error                              | `source`          |
| `repeat`                                  | `off                                | one                                                                                                     | all`              | `setPlayerCmd:loopmode:<LOOPMODE_SET[repeat:shuffle]>` using current `shuffle` | `repeat`     |
| `shuffle`                                 | bool                                | same, using current `repeat`                                                                            | `shuffle`         |
| `preset`                                  | 1..`preset_max` or name             | name → number via `preset_list` (case-insensitive); `MCUKeyShortClick:<n>` (W-14)                       | `title`, `source` |
| `queue_index`                             | 1..`queue_length`                   | PlayQueue `PlayQueueWithIndex {QueueName: <current>, Index}` — **0.2.0**, needs `BrowseQueue` first     |                   |
| `join`                                    | master ip **or instance name**?     | `ConnectMasterAp:JoinGroupMaster:eth<ip>:wifi0.0.0.0` sent to **this** device (W-12; ip only in 0.1.0)  | `group_role`      |
| `leave`                                   | any                                 | `multiroom:SlaveKickout:<own ip>` sent to the **master** (`group_master` ip, second `HttpApi` instance) | `group_role`      |
| `ungroup`                                 | any                                 | `multiroom:Ungroup` (this device must be master)                                                        | `group_slaves`    |
| `kick`                                    | slave ip or name                    | `multiroom:SlaveKickout:<ip>`                                                                           | `group_slaves`    |
| `reboot`                                  | `true`                              | `reboot`                                                                                                | —                 |
| `cmd`                                     | raw command string                  | only with `--raw-set`; response published to `status/cmd_result` (not retained)                         | —                 |

Deferred to 0.2.0 (user scope decision, see §5): `eq`, `eq_preset`, `output`,
`sleep_timer`, `led`, `max_volume`, `device_name`.

`set/refresh` (1.0.0; was `get/<item>` in 0.1): payload `status` (default) → re-seed of
the playback state; `presets`, `device`, `group`, `metadata` → the corresponding refresh;
unknown → `warn`. The core subscribes to `set/#` and `maintenance/set/+` only.

### 3.7 `lib/device.js` — `Device` (state orchestration)

```js
new Device({api, upnp /* null with --no-upnp */, pollInterval, positionInterval, log});
device.start() / device.stop();
device.on('connected', bool); // http api reachable ↔ connected 2/1 (W-10)
device.on('change', item, value); // normalised items, deduped by value
device.on('upnp', 'events' | 'polling');
device.state; // Map of last values
device.refresh(what); // 'status' | 'presets' | 'device' | 'group' | 'metadata'
device.verify(items); // targeted re-read 500 ms after a set (W-15)
```

**Start sequence**: `statusEx()` (→ `connected 2`, device items) → `upnp.describe()`
(model/udn; failure → `warn`, polling mode) → seed: `getInfoEx()` (fallback
`playerStatus()`), `metaInfo()`, presets (`getKeyMapping()` fallback `presetInfo()`),
`slaveList()` if master → publish everything → `upnp.subscribe()`.

**Event handling**: each GENA variable maps to items (`TransportState` → `play_state`,
`Volume` → `volume`, `Mute` → `mute`, `CurrentTrackMetaData` → track items,
`LoopMode` → `repeat`/`shuffle`, `PlaybackStorageMedium`/`TrackSource` → `source`,
`RelativeTimePosition`/`CurrentTrackDuration` → position anchor/`duration`, `Slave` →
`refresh('group')`). A track change (title/artist/album/uri differs) triggers
`metaInfo()` 1 s later for `sample_rate`/`bit_depth`/`bitrate` and `album_art` when the
DIDL lacked them.

**Polling scheduler (W-11)**:

| condition                                       | `playerStatus()`                                                 | `statusEx()` | `metaInfo()`         |
| ----------------------------------------------- | ---------------------------------------------------------------- | ------------ | -------------------- |
| events healthy                                  | 30 s                                                             | 60 s         | on track change only |
| events unhealthy / not subscribed / `--no-upnp` | `--poll-interval` (1 s) while `playing`/`loading`, 5 s otherwise | 60 s         | on track change      |
| http unreachable                                | 5 s → backoff to 30 s                                            | —            | —                    |

Health (`events` vs `polling`, published as `status/upnp`): `events` while a
subscription is active **and** polls do not detect changes the events missed. A poll
that finds `play_state`/`title`/`volume`/`mute` differing from event-fed state counts as
a miss; 3 misses within 5 min → `polling` + force re-subscribe; 10 min without a miss
after a successful subscribe → `events`. Transitions logged (`warn` down, `info` up with
duration). Polls also apply their values regardless (last writer wins), so state is
never wrong for longer than one poll interval.

**Position (W-5)**: anchor `{position, at}` from every event/poll; while `playing`, a
timer every `--position-interval` s publishes `position = anchor + (now − at)`
(clamped to `duration`), not retained. Paused/stopped → publish once, stop timer.

**Clearing (W-16)**: on `play_state = stopped` and on `source` change, track items
(`title`, `artist`, `album`, `album_art`, `quality`, `sample_rate`, `bit_depth`,
`bitrate`, `origin_source`, `duration`, `position`) are set to `''`/`0`. Paused keeps
them.

**Multiroom (W-12)**: `group_role` from `statusEx.group`/`playerStatus.type`
(`master` when `slaveList().length > 0`, `slave` when `group == 1`, else `standalone`).
Slave: `group_master` = master ip (from `statusEx.master_uuid`/`host`-fields if present —
verify on device, else from the `Slave` event / OQ-43); a second `HttpApi` pointed at
the master mirrors `title/artist/album/album_art/quality/sample_rate/bit_depth/bitrate/
play_state/position/duration` onto this instance's topics using the master's
`getInfoEx`/`metaInfo` on the same poll schedule (the slave's own UPnP events still
drive `volume`/`mute`). Master: `group_slaves` = JSON `[{name, ip, uuid}]`, refreshed on
`Slave` events and every 60 s.

**Connected (W-10)**: `2` as soon as `statusEx()` succeeds, `1` after a
`ECONNFAILED`/`ETIMEDOUT` on any request when the next `statusEx()` also fails
(single failures are tolerated); transitions logged with downtime.

**Album art (W-13)**: `album_art` = URL as reported. With `--album-art-data`: on change,
fetch with TLS verification off (max 2 MB, 10 s), publish raw bytes retained on
`status/album_art_data`; clear (empty payload) when `album_art` clears. HA discovery then
adds an `image` entity with `image_topic`.

### 3.8 `index.js` — MQTT

_1.0.0:_ `createAdapter({pkg, config, deviceLabel: 'wiim', info, discovery, discoveryTriggers,
onSet, onMqttConnect, onShutdown})` from the core owns the broker connection, LWT,
`connected`, retained status (`StatusTracker`, `{val, ts, lc}`), `info`, the maintenance
topics, discovery (re)publishing and shutdown. index.js wires `Device` events into
`setDeviceConnected()` / `pubStatus()`, handles `set/<item>` (`refresh`, raw `cmd`,
`commandFor()` → `device.command()` → `device.verify()`; rejections are logged by the core
at `warn`) and publishes `album_art_data` as raw bytes on `adapter.mqtt` (re-sent after a
reconnect).

`<name>/info` (retained JSON): the core fields (`name`, `version`, `spec`, `node`, `host`,
`pid`, `started`, `maintenance`) plus `address`, `api` and
`device: {name, model, firmware, uuid, mac, ip, upnp: 'events'|'polling'|'off'}`; re-published
(coalesced) when those device facts change — no `uptime`, no periodic re-publish.

### 3.9 Topics (retained unless noted; snake_case, T-9)

| item                                                                                | type                 | set          | notes                                                                                                    |
| ----------------------------------------------------------------------------------- | -------------------- | ------------ | -------------------------------------------------------------------------------------------------------- |
| `play_state`                                                                        | enum                 | yes          | `playing                                                                                                 | paused  | stopped | loading` |
| `source`, `source_list`                                                             | string, JSON[]       | yes          | `source_list` = switchable names only (`wifi`, `bluetooth`, `line_in`, `optical`, `usb`, + model extras) |
| `volume`, `mute`                                                                    | int, bool            | yes          |                                                                                                          |
| `title`, `artist`, `album`, `album_art`                                             | string               | —            | `''` when unknown/cleared                                                                                |
| `album_art_data`                                                                    | bytes                | —            | only with `--album-art-data`                                                                             |
| `quality`, `sample_rate`, `bit_depth`, `bitrate`, `origin_source`                   | string/int           | —            | `LOSSLESS`, 44100, 16, 1411, `Tidal`                                                                     |
| `duration`                                                                          | int (s)              | —            | seconds (not ms — consistent with `position`/`seek`)                                                     |
| `position`                                                                          | int (s)              | yes (`seek`) | **not retained**, interpolated                                                                           |
| `repeat`, `shuffle`                                                                 | enum, bool           | yes          |                                                                                                          |
| `queue_index`, `queue_length`                                                       | int                  | —            | from `plicurr`/`plicount`                                                                                |
| `preset_list`, `preset_max`                                                         | JSON[], int          | —            | `[{number, name, source, pic}]`                                                                          |
| `group_role`, `group_master`, `group_slaves`                                        | enum, string, JSON[] | —            | `standalone                                                                                              | master  | slave`  |
| `device_name`, `model`, `firmware`, `update_available`, `rssi`, `ip`, `mac`, `uuid` | —                    | —            | from `getStatusEx`, 60 s                                                                                 |
| `upnp`                                                                              | enum                 | —            | `events                                                                                                  | polling | off`    |
| `cmd_result`                                                                        | string               | —            | not retained, `--raw-set` only                                                                           |

Set-only: `volume_up`, `volume_down`, `play`, `pause`, `stop`, `next`, `prev`, `toggle`,
`seek`, `preset`, `join`, `leave`, `ungroup`, `kick`, `reboot`, `refresh`, `cmd`.
Plus the core's `<name>/info` and `<name>/maintenance/set/{loglevel,restart}` (1.0.0).

### 3.10 Home Assistant discovery (`lib/hadiscovery.js`)

Device: identifiers `wiim2mqtt_<name>` + `uuid`, manufacturer `WiiM`, model from
`project`/`hardware`, `sw_version` = firmware, `configuration_url` = `https://<ip>`.
Availability `connected >= 2`. Components:

- `number` volume (0–100 slider) · `switch` mute · `switch` shuffle
- `select` source (options = `source_list`), `select` repeat (`off/one/all`),
  `select` preset (options = names from `preset_list`; `cmd_t set/preset`)
- `button` play, pause, stop, next, prev, toggle
- `sensor` play_state, title, artist, album, quality, sample_rate, bit_depth, bitrate,
  source (as sensor too), group_role; diagnostic: model, firmware, ip, mac, rssi, upnp
- `image` album art: `url_topic: status/album_art` by default; with
  `--album-art-data` → `image_topic: status/album_art_data`
- `update` firmware: `installed_version` = firmware, `latest_version` = `NewVer` when
  `update_available`

Re-publish triggers (`DISCOVERY_TRIGGERS`): `source_list`, `preset_list`, `model`,
`firmware`, `uuid`. MQTT media player payload: fleet OQ-17/OQ-22, later.

### 3.11 `--install` (lib/install.js)

_1.0.0:_ the core's `createInstaller()` (template unit `wiim2mqtt@<name>`,
`/etc/wiim2mqtt/<name>.env`, shared `/etc/mqtt-interfaces/broker.env`,
`/var/lib/wiim2mqtt/<name>`, `Restart=always`, hardening). wiim2mqtt adds a `beforeStart`
hook: if `--callback-port` is not given (and upnp is on), the instance keeps the port from
its existing env file or gets the first free one from 49200 upwards
(`WIIM2MQTT_CALLBACK_PORT`) so firewall rules are stable (W-9).

### 3.12 Logging

The core logger (`adapter.log`; journald-aware, `WIIM2MQTT_LOG_FORMAT`, runtime level via
`maintenance/set/loglevel`) — passed into `HttpApi`, `UpnpClient` and `Device`. Prefixes: `mqtt >`/`mqtt <`,
`api >`/`api <`, `upnp >`/`upnp <` (SOAP + GENA), all at `debug`. Fleet rules: device
unreachable = `warn` once + recovery `info` with downtime; subscription loss/regain the
same; every failed `set` = `warn` with topic, payload, reason; `error` only for config/
broker auth. Unknown event variables / metadata keys → `debug`, never a failure.

### 3.13 Tests

- `test/api.test.js`: fake `httpapi.asp` server (https with a throwaway self-signed
  cert generated at test time via `node:crypto`/`openssl`? → use **http** in the mock and
  `--api-url http://127.0.0.1:<port>`; TLS-off behaviour covered by a single https test
  with a pre-generated cert in `test/fixtures/`): response normalisation, hex decode,
  `Failed`, timeout, serialisation.
- `test/didl.test.js`: fixtures captured from the Pro via `scripts/dump.js`
  (`LastChange` AVTransport/RenderingControl, DIDL with `song:*`, DIDL without
  `xmlns:song`, JSON metadata, bare `&`).
- `test/upnp.test.js`: `scripts/mock-wiim.js` in-process: describe, SOAP `GetInfoEx`,
  SUBSCRIBE/renew/`412`→resubscribe, initial-NOTIFY watchdog (fake timers), unsubscribe.
- `test/device.test.js`: scheduler and health state machine with fake timers, seeding,
  clearing rules, position interpolation, verify-after-set.
- `test/commands.test.js`: every row of §3.6, enum round-trips (`LOOP` ↔ `LOOPMODE_SET`).
- `test/hadiscovery.test.js` (`discoveryModel()` + the core's `devicePayload()`),
  `test/install.test.js` (unit/env file through the core, callback port assignment),
  `test/config.test.js` (options, env precedence, `MQTT_*` fallback, JSON Schema),
  `test/cli.test.js` (spawns `index.js --config-schema` / `--help` / invalid options),
  `test/payload.test.js` (the core's payload conventions index.js relies on).
- `scripts/e2e.sh`: mock-wiim + mosquitto container; assert `connected 2`, status seed,
  `set/volume` → `status/volume`, subscription renewal, shutdown `connected 0`.

### 3.14 `scripts/dump.js <address>`

Prints (read-only): `getStatusEx`, `getPlayerStatus` (decoded), `getMetaInfo`,
`getPresetInfo`, `EQGetStat`/`EQGetList`, `getNewAudioOutputHardwareMode`,
`multiroom:getSlaveList`, UPnP `description.xml` service list, `GetInfoEx`,
`GetKeyMapping`, and — with `--listen 20` — 20 s of raw GENA NOTIFY bodies. Output is
what users attach to issues (OQ-35/OQ-42) and what `test/fixtures/` is built from.

---

## 4. Decisions

| ID   | Decision                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W-1  | **Hybrid transport**: UPnP GENA events primary state source; HTTPS API for all commands, seed/fallback polling and everything UPnP lacks. HTTP-only misses Spotify metadata and lags; UPnP-only lacks EQ/output/presets/device info and dies silently.                                                                                                                                                   |
| W-2  | **No third-party UPnP library**: GENA + the few SOAP actions are implemented on `node:http`; XML via `fast-xml-parser` (lenient). The prior-art libs are unmaintained and caused the failures.                                                                                                                                                                                                           |
| W-3  | **lgtv2mqtt 2.0 twin** (T-8): ESM, node ≥20.19, `mqtt` ^5, `yargs` ^17, eslint + prettier, `node:test`; `lib/{payload,log,install,hadiscovery}.js` copied and kept in sync. Third core-lib extraction candidate.                                                                                                                                                                                         |
| W-4  | **Normalised vocabulary** on friendly topics (`play_state`, `source`, `repeat`/`shuffle`, `output`); raw `mode`/`loop` numbers and UPnP strings never leak. Raw passthrough only via `--raw-set`.                                                                                                                                                                                                        |
| W-5  | **Position interpolated locally**, published not retained at `--position-interval` (0 = off); `duration`/`position`/`seek` in seconds.                                                                                                                                                                                                                                                                   |
| W-6  | ~~Multiroom v1 local-only~~ → superseded by W-12.                                                                                                                                                                                                                                                                                                                                                        |
| W-7  | **HA discovery** = entity bundle (§3.10); MQTT-media-player payload once fleet OQ-17/22 is decided.                                                                                                                                                                                                                                                                                                      |
| W-8  | → W-10.                                                                                                                                                                                                                                                                                                                                                                                                  |
| W-9  | **Callback (OQ-30)**: host auto-detected via a connected UDP socket, `--callback-host` override; port ephemeral, `--callback-port` to pin, `--install` writes a deterministic port; missing initial NOTIFY within 30 s → one `warn`, polling mode, keep retrying with backoff.                                                                                                                           |
| W-10 | **`connected` (OQ-32)**: `2` = HTTP API reachable. UPnP health is the separate item `status/upnp` (`events                                                                                                                                                                                                                                                                                               | polling | off`); HA availability does not flap on subscription renewals. |
| W-11 | **Polling (OQ-31)**: pywiim-style adaptive — events healthy: `getPlayerStatus` 30 s, `getStatusEx` 60 s; unhealthy/`--no-upnp`: `--poll-interval` (1 s) playing, 5 s idle; `getMetaInfo` on track change. Misses detected by comparing poll vs event state force a re-subscribe.                                                                                                                         |
| W-12 | **Multiroom (OQ-33)**: a slave instance polls its master's API directly and mirrors the master's track/play items onto its own topics; `join`/`leave`/`ungroup`/`kick` issued to whichever device the API requires. No cross-instance MQTT coupling. `join` by instance name: OQ-43.                                                                                                                     |
| W-13 | **Album art (OQ-34)**: `album_art` URL as reported; `--album-art-data` additionally publishes the bytes retained on `status/album_art_data` for HA `image`/displays. No resizing, no HTTP proxy.                                                                                                                                                                                                         |
| W-14 | **Presets (OQ-36)**: `set/preset` accepts 1..`preset_max` (from `GetKeyMapping.MaxNumber`, fallback 12) or a name from `preset_list`; `MCUKeyShortClick:<n>` for all of them (verify 13–20 on the Pro, see §5).                                                                                                                                                                                          |
| W-15 | **Verify after set (OQ-37)**: every successful set schedules a targeted re-read of the `verify` items 500 ms later; if the value did not change, `warn` ("set had no effect"). The re-read value is published like any poll result.                                                                                                                                                                      |
| W-16 | **Clearing (OQ-38)**: track items cleared on `play_state = stopped` and on `source` change; kept while paused.                                                                                                                                                                                                                                                                                           |
| W-18 | **1.0.0 = core port (2026-08-26)**: config, MQTT, `{val, ts, lc}` (default on), `info`, `maintenance`, discovery publishing, installer and logging from mqtt-interfaces-core 0.6; `get/<x>` → `set/refresh`; `--probe` dropped (would be an instance option in the schema); `--address` mandatory. Status/set items, HA device id and unique ids unchanged. Supersedes the "lgtv2mqtt twin" part of W-3. |
| W-17 | **0.1.0 scope**: items in §3.9 incl. presets 1–20 and multiroom status/commands. EQ, audio output, sleep timer, LED, max volume, device name, queue control → 0.2.0. `--api-url` ships in 0.1.0 (it is a five-line escape hatch, no auto-probe, no non-WiiM support claims).                                                                                                                             |

---

## 5. Milestones / build order

### 0.1.0 — replaces the Node-RED flows for one WiiM Pro

_Status 2026-08-22: steps 1–10 implemented (83 unit tests, e2e against the mock); deployed as `wiim2mqtt@hobbyraum` and running; first real capture (`test/fixtures/capture.log`, WiiM Pro Plus, fw 4.8.814734) folded into the parsers — remaining step-11 checks and step 12 open._

Order chosen so each step is testable without a device until the last one:

1. [x] **Scaffold**: copy from `../lgtv2mqtt/lgtv2mqtt` → package.json (name, description,
       deps minus `lgtv2`, plus `fast-xml-parser`), eslint/prettier config, CI + release
       workflows, Dockerfile (`WIIM2MQTT_*`, `EXPOSE` note for the callback port, doc:
       `--network host` recommended), `deploy.sh`, LICENSE, AGENTS.md + CLAUDE.md
       (`@AGENTS.md`), CHANGELOG.md (`0.1.0 — initial`), `.gitignore`, `git init`.
       `lib/payload.js`, `lib/log.js` (prefix), `lib/install.js` (SERVICE, callback port)
       with their tests adapted.
2. [x] `config.js` per §3.2 + `test/config.test.js` (env precedence, `--probe`,
       `address` requirement).
3. [x] `lib/api.js` + `test/api.test.js` (§3.3).
4. [x] `lib/didl.js` + fixtures + tests (§3.5). Fixtures initially hand-written from
       the documented shapes; replaced by real captures in step 11.
5. [x] `scripts/mock-wiim.js` (http api subset: getStatusEx/getPlayerStatus/getMetaInfo/
       getPresetInfo/getSlaveList/setPlayerCmd:*/MCUKeyShortClick; UPnP description,
       `GetInfoEx`, `GetKeyMapping`, GENA with configurable renewal failure and event
       emission on state change) — used by tests and e2e.
6. [x] `lib/upnp.js` + `test/upnp.test.js` (§3.4).
7. [x] `lib/commands.js` + tests (§3.6).
8. [x] `lib/device.js` + tests (§3.7: seeding, scheduler, health, position, clearing,
       verify, multiroom mirroring against two mock instances).
9. [x] `index.js` (§3.8) + `lib/hadiscovery.js` + tests; `scripts/e2e.sh`.
10. [x] `scripts/dump.js`, `--probe`, README (options, topic table with
        **verified-on-Pro** / **unverified** marks, Docker/host-network and callback
        notes, HA section), CHANGELOG.
11. [ ] **Real device**: run `scripts/dump.js` against the Hobbyraum Pro, turn the
        captures into `test/fixtures/`, fix parsers; deploy as `wiim2mqtt@hobbyraum`
        via `deploy.sh`; verify checklist: seed, events for play/pause/track change/
        volume from the WiiM app, renewal survives > 30 min, pull the network cable →
        `connected 1` → back `2` + re-subscribe, `set/volume|mute|preset|source|repeat|
shuffle|seek|next`, presets 13–20 (W-14), Spotify Connect + AirPlay + Tidal
        metadata, multiroom join/leave with a second LinkPlay device if available,
        HA entities, `--album-art-data`, `--no-upnp`, `--install`.
12. [ ] Migrate the Node-RED dashboard to `hobbyraum/status/*`; stop `upnp-sub-mqtt`
        and flows 1–3 (keep `prior-art/` until 1.0). Tag `v0.1.0` → npm + GHCR.

### 0.2.0

- [ ] EQ (`eq` on/off, `eq_preset` + `eq_list` via `EQGetList/EQLoad`), `output` +
      `output_list`, `sleep_timer` (`setShutdown`/`getShutdown`), `led`, `max_volume`,
      `device_name`; HA entities for them.
- [ ] Queue: `queue` (JSON via `BrowseQueue`, on `get/queue` only), `set/queue_index`.
- [ ] OQ-43 `join` by instance name, OQ-39 band EQ, OQ-41 alarms.

### 1.0.0 — on mqtt-interfaces-core (done 2026-08-26, W-18)

- [x] Ported to mqtt-interfaces-core 0.6.1: `parseConfig()` (shared options, `WIIM2MQTT_*`,
      `MQTT_*` fallback, `--config-schema` with `x-env`/`x-secret`), `createAdapter()`
      (connected/status/info/maintenance/discovery/shutdown), `createInstaller()` with the
      callback-port hook, core logger and payload helpers. `mqtt`/`yargs` no longer direct deps.
- [x] `{val, ts, lc}` payloads by default, `<name>/set/refresh` replaces `get/<x>`, `--probe`
      removed, `mqttInterfaces` field + `mqtt-interfaces` keyword, `deploy` script, README /
      CHANGELOG / AGENTS.md on the fleet conventions, tests for schema, CLI, installer, payloads.
- [ ] Deploy as `wiim2mqtt@hobbyraum` (re-run `--install` once: the unit changes, the env file
      and callback port are kept); switch the Node-RED dashboard to the `{val, ts, lc}` payloads
      or set `WIIM2MQTT_JSON_PAYLOADS=false`; check the instance in she's Services page.

### Later

- [ ] Dumps from other models (Mini/Amp/Ultra) → `SOURCES`/`OUTPUTS` completed (OQ-35).
- [ ] MQTT media player payload (fleet OQ-17/OQ-22).
- [ ] Remove `prior-art/`.
- [ ] Fleet B-2 discovery hints for the catalog: `mdns _linkplay._tcp`,
      `ssdp urn:schemas-upnp-org:device:MediaRenderer:1` + `PlayQueue` service check,
      `tcp 443 getStatusEx` — once the core defines the field.

---

## 6. Open questions (non-blocking for 0.1.0)

- **OQ-35 — Source/output tables per model.** `mode` numbers for HDMI/phono/coax and
  the Ultra/Amp output modes are undocumented. 0.1.0 builds `source_list` from the
  documented switchable set + names learned from `PlaybackStorageMedium`; extend from
  user dumps.
- **OQ-39 — EQ scope** (0.2.0): presets only, or bass/treble (`setEqualizer`,
  undocumented) / 10-band too? Decide when looking at how HA should represent it.
- **OQ-41 — Alarms**: `get/setAlarmClock` exposed at all?
- **OQ-42 — Verification marks**: README marks every item verified-on-Pro vs
  unverified; ask users for `scripts/dump.js` output like lgsb2mqtt does. Yes — baked
  into step 10/11.
- **OQ-43 — `set/join` by instance name.** Would need a name→ip map (`--peer
name=ip,…`) or a lookup of `+/info` on the broker (reads another instance's `address`
  field — cheap, uses the fleet's introspection topic). Proposal for 0.2.0: `+/info`
  lookup; 0.1.0 accepts ip only.
- **OQ-44 — How a slave learns its master's ip.** Candidates: `getStatusEx` fields on a
  slave (`master_uuid`? `host`?), the UPnP `Slave` event, or asking each known peer's
  `getSlaveList`. Needs a capture from a grouped device (step 11); until then
  `group_master` may be empty on slaves and mirroring is skipped with a `debug` note.
- **OQ-45 — `connected 1` threshold**: one failed request vs. two consecutive
  `statusEx()` failures (spec says two). Tune after observing the Pro's behaviour
  during firmware updates / reboots.
