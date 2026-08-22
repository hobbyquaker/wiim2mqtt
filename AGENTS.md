# Agent instructions — wiim2mqtt

## What this is

wiim2mqtt is an MQTT interface ("bridge"/"adapter") for WiiM audio streamers (WiiM Pro /
Pro Plus / Mini / Amp / Ultra — all LinkPlay based). It talks to the device over two
channels — **UPnP GENA events** (primary state source) and the **LinkPlay HTTP API**
(`https://<ip>/httpapi.asp?command=…`, for commands, seeding and fallback polling) — and
to an MQTT broker, publishing state and accepting commands, and announces the device to
Home Assistant via MQTT discovery.

It is one of many `xyz2mqtt` adapters by the same author (lgtv2mqtt, lgsb2mqtt, …). All
follow the [mqtt-smarthome](https://github.com/mqtt-smarthome/mqtt-smarthome)
architecture. Consistency with that convention and with the sibling adapters is a hard
requirement — lgtv2mqtt 2.0 is the template this repo was copied from; keep `lib/payload.js`,
`lib/log.js`, `lib/install.js` and the index.js structure aligned. ROADMAP.md holds the
analysis, the implementation spec (§3), decisions (W-n) and open questions; the fleet-wide
plan lives in the lgsb2mqtt ROADMAP.

## MQTT conventions (mqtt-smarthome)

Topic structure is `<name>/<function>/<item>`, `<name>` is the instance name (default
`wiim`, CLI option `--name`):

- `<name>/connected` — retained integer, published via LWT and on state changes:
  `0` = not connected to MQTT, `1` = MQTT but the http api is unreachable, `2` = MQTT and
  http api reachable. UPnP event health is **not** part of this; it is the item `status/upnp`
  (`events` | `polling` | `off`).
- `<name>/status/<item>` — retained state reports, friendly snake_case items (`play_state`,
  `source`, `volume`, `mute`, `title`, `artist`, `album`, `album_art`, `quality`,
  `sample_rate`, `bit_depth`, `bitrate`, `duration`, `repeat`, `shuffle`, `queue_index`,
  `preset_list`, `group_role`, `device_name`, `model`, `firmware`, …). `position` is **not**
  retained (interpolated locally every `--position-interval` s while playing). Plain values
  by default, `{val, ts, lc}` JSON with `--json-payloads`. Lists are JSON arrays.
- `<name>/set/<item>` — commands, same item names plus set-only items (`volume_up`, `play`,
  `pause`, `next`, `seek`, `preset`, `join`, …). Plain values; `{"val": ...}` JSON is
  accepted too. `<name>/set/cmd` is a raw http api passthrough, **off by default** (`--raw-set`).
- `<name>/get/<item>` — explicit refresh (`status`, `presets`, `device`, `group`, `metadata`).
- `<name>/info` — retained JSON about the running instance and the device.

QoS 0 everywhere. Do not rename topics outside of a major release.

## Code layout (ES modules, node >= 20.19)

- `index.js` — wiring: MQTT connection, set/get dispatch, `Device` lifecycle, discovery
  (re)publishing, `info`, shutdown. `--install/--uninstall/--probe` short-circuit here.
- `lib/api.js` — `HttpApi`: https client with TLS verification off (self-signed cert),
  per-device request serialisation, response normalisation (`OK` / JSON-with-string-numbers /
  `{"status":"Failed"}`), hex decoding of `Title/Artist/Album`, typed `ApiError`s
  (`ECONNFAILED`, `ETIMEDOUT`, `EHTTP`, `EFAILED`, `EUNKNOWN`, `EFORMAT`).
- `lib/upnp.js` — `UpnpClient`: description.xml, SOAP actions (`GetInfoEx`, `GetKeyMapping`),
  GENA subscribe/renew/unsubscribe with a single NOTIFY listener. Renewal failures (WiiM
  answers `412` after a while) and a missing initial NOTIFY (`ENOTIFY`, callback unreachable)
  both emit `lost` and re-subscribe with backoff. No third-party UPnP library (W-2).
- `lib/didl.js` — pure parsers: GENA propertyset, `LastChange`, DIDL-Lite / JSON track
  metadata incl. the `song:*` extensions; lenient towards undeclared namespaces and bare `&`.
- `lib/device.js` — `Device`: the one normalised state. Seeds from `getStatusEx` +
  `GetInfoEx`/`getPlayerStatus` + `getMetaInfo` + presets + group, applies events, runs the
  adaptive poll scheduler and the event-health tracker (poll-detected changes the events
  missed → `polling` + re-subscribe), position interpolation, track clearing on stop/source
  change, verify-after-set, multiroom role + master mirroring.
- `lib/commands.js` — pure `commandFor(item, value, get)` mapping plus the enum tables
  (`SOURCES`, `LOOP` ↔ `LOOPMODE_SET`, `PLAY_STATES`, `TRANSPORT_STATES`). Extend here for
  new set items.
- `lib/hadiscovery.js` — `buildDiscovery()` device-based HA discovery payload from the last
  known values (`source_list`, `preset_list`, `model`, … trigger a re-publish via
  `DISCOVERY_TRIGGERS` in index.js).
- `lib/payload.js`, `lib/log.js`, `lib/install.js` — shared with lgtv2mqtt 2.0 (verbatim apart
  from names; `install.js` additionally hands out a deterministic `--callback-port` per instance).
- `config.js` — yargs CLI; every option also via `WIIM2MQTT_*` env vars. `parseConfig()` is
  called by index.js (not at import time, so tests can import it).
- `scripts/mock-wiim.js` — fake device (http api subset + UPnP renderer with GENA) used by the
  tests and `scripts/e2e.sh`; `scripts/dump.js <address>` — read-only dump of a real device;
  `scripts/live.sh` — run against a real device with a throwaway broker.
- `test/` — node:test unit tests (`npm test`) for every `lib/` module; the upnp/device tests
  run against the in-process mock.

## Style & practices

- Plain JavaScript ES modules, no build step. 4-space indentation, semicolons,
  eslint + prettier (`npm run lint`, `npm run format`). **Let a failing lint stop you.**
- Keep dependencies minimal (`mqtt`, `yargs`, `fast-xml-parser`); this runs on small
  always-on machines.
- Never make default config values point at personal infrastructure.
- Log at `debug` with the `mqtt >`/`mqtt <`/`api >`/`api <`/`upnp >`/`upnp <` prefix style.
  An unreachable device and a lost subscription are `warn` (transition only, recovery at
  `info` with the downtime); every rejected `set` is a `warn` with topic, payload and reason.
- Friendly topics carry normalised vocabularies only (`play_state`, `source`, `repeat`,
  `shuffle`); raw `mode`/`loop` numbers never leak (W-4).

## Running

```
node index.js --address <wiim-ip> --mqtt-url mqtt://<broker> --verbosity debug
```

UPnP events need the device to reach this host's NOTIFY listener (`--callback-host`,
`--callback-port`; Docker: `--network host`). Without events the adapter still works
(polling, `status/upnp = polling`).

## Known weak spots

- Everything below "documented" in ROADMAP §2 is from the official v1.2 PDF and community
  sources; items are **verified on a WiiM Pro only** where the README says so. `mode`
  numbers for HDMI/phono/coax (Amp/Ultra) are unknown (OQ-35).
- How a slave learns its master's ip is unverified (OQ-44): `applyStatusEx` looks for a
  `*master*ip*`-like key; without it `group_master` stays empty and no mirroring happens.
- `MCUKeyShortClick` for presets 13–20 is unverified (W-14).
- `test/fixtures/capture.log` is a real `scripts/dump.js` capture (WiiM Pro Plus, fw 4.8.814734,
  wired, playing Amazon Music); `test/fixtures.test.js` pins the parsers to it. Known from it:
  `getPlayerStatus.totlen` is `0` for streaming services (duration comes from UPnP), DIDL
  `res@duration` is in milliseconds, `getPresetInfo` uses `"unknow"` placeholders,
  `GetKeyMapping` names carry a `_#~<timestamp>` suffix, wired devices report `RSSI 0`.
