# Agent instructions — wiim2mqtt

## What this is

wiim2mqtt is an MQTT interface ("bridge"/"adapter") for WiiM audio streamers (WiiM Pro /
Pro Plus / Mini / Amp / Ultra — all LinkPlay based). It talks to the device over two
channels — **UPnP GENA events** (primary state source) and the **LinkPlay HTTP API**
(`https://<ip>/httpapi.asp?command=…`, for commands, seeding and fallback polling) — and
to an MQTT broker, publishing state and accepting commands, and announces the device to
Home Assistant via MQTT discovery.

It is one of many `xyz2mqtt` adapters by the same author (lgtv2mqtt, lgsb2mqtt, cul2mqtt, …).
All follow the [mqtt-smarthome](https://github.com/mqtt-smarthome/mqtt-smarthome) architecture
and, since 1.0, are built on
[mqtt-interfaces-core](https://github.com/hobbyquaker/mqtt-interfaces-core)
(`../mqtt-interfaces-core` when checked out next to this repo — generic fixes go there; its
README is the complete guide to building an adapter). Consistency with the core's conventions
and with lgtv2mqtt 3 / lgsb2mqtt 2 / cul2mqtt 1 is a hard requirement. ROADMAP.md holds the
analysis, the implementation spec (§3), decisions (W-n) and open questions.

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
  retained (interpolated locally every `--position-interval` s while playing). `{val, ts, lc}`
  JSON by default, plain values with `--no-json-payloads`; `album_art_data` is raw bytes.
- `<name>/set/<item>` — commands, same item names plus set-only items (`volume_up`, `play`,
  `pause`, `next`, `seek`, `preset`, `join`, `refresh`, …). Plain values; `{"val": ...}` JSON is
  accepted too. `<name>/set/cmd` is a raw http api passthrough, **off by default** (`--raw-set`).
- `<name>/info` — retained JSON about the running instance (core fields + `address`, `api`,
  `device`), `<name>/maintenance/set/{loglevel,restart}` — provided by the core.

QoS 0 everywhere. Do not rename topics outside of a major release.

## Code layout (ES modules, node >= 20.19)

- `index.js` — `createAdapter()` from the core plus the WiiM part: `Device` events mirrored
  into `connected` / `pubStatus()`, `info` extras, `handleSet()` (refresh, raw `cmd`,
  `commandFor()` → `device.command()` → `device.verify()`), `album_art_data` published as raw
  bytes on `adapter.mqtt`. `--install/--uninstall` short-circuit in `handleInstall(config)`.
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
  change, verify-after-set, multiroom role + master mirroring. Takes any logger with
  `debug/info/warn/error` (the adapter passes the core logger).
- `lib/commands.js` — pure `commandFor(item, value, get)` mapping, `refreshTarget()` and the
  enum tables (`SOURCES`, `LOOP` ↔ `LOOPMODE_SET`, `PLAY_STATES`, `TRANSPORT_STATES`). Extend
  here for new set items. Payload helpers (`toBoolean`, `toVolume`) come from the core.
- `lib/hadiscovery.js` — `discoveryModel()`: pure device block (id, device, entity map via the
  core's `entity()`) from the last known values; the core publishes it and re-publishes when
  `source_list`, `preset_list`, `model`, … change (`discoveryTriggers` in index.js).
- `lib/install.js` — the core installer (`createInstaller`) wired to wiim2mqtt; `beforeStart`
  hands out a deterministic `--callback-port` per instance (49200+).
- `config.js` — adapter options (`OPTIONS`) plus `check()` on top of the core's `parseConfig()`
  (shared MQTT/name/discovery/maintenance options, `WIIM2MQTT_*` env vars, `--config-schema`).
  Parses at import time; tests set `WIIM2MQTT_ADDRESS` before a dynamic import and use
  `parse({argv, env})`. `apiUrlOf(config)` derives the api url.
- `scripts/mock-wiim.js` — fake device (http api subset + UPnP renderer with GENA) used by the
  tests and `scripts/e2e.sh`; `scripts/dump.js <address>` — read-only dump of a real device;
  `scripts/live.sh` — run against a real device with a throwaway broker.
- `test/` — node:test unit tests (`npm test`) for every `lib/` module, the config schema and the
  CLI (`test/cli.test.js` spawns `index.js --config-schema` / `--help`); the upnp/device tests
  run against the in-process mock.

## Style & practices

- Plain JavaScript ES modules, no build step. 4-space indentation, semicolons,
  eslint + prettier (`npm run lint`, `npm run format`). **Let a failing lint stop you.**
- Keep dependencies minimal (`mqtt-interfaces-core`, `fast-xml-parser`); `mqtt` and `yargs`
  come with the core — do not depend on them directly. This runs on small always-on machines.
- Never make default config values point at personal infrastructure.
- Log at `debug` with the `mqtt >`/`mqtt <`/`api >`/`api <`/`upnp >`/`upnp <` prefix style.
  An unreachable device and a lost subscription are `warn` (transition only, recovery at
  `info` with the downtime); every rejected `set` is a `warn` with topic, payload and reason.
- Friendly topics carry normalised vocabularies only (`play_state`, `source`, `repeat`,
  `shuffle`); raw `mode`/`loop` numbers never leak (W-4).
- Every credential option gets `secret: true`; a raw/transmit topic is opt-in.
- Release: bump `version` in package.json + lockfile, `## x.y.z` section in CHANGELOG.md, tag
  `vX.Y.Z`; the workflow publishes to npm, GHCR and creates the GitHub release.

## Running

```
node index.js --address <wiim-ip> --mqtt-url mqtt://<broker> --verbosity debug
```

UPnP events need the device to reach this host's NOTIFY listener (`--callback-host`,
`--callback-port`; Docker: `--network host`). Without events the adapter still works
(polling, `status/upnp = polling`). `scripts/e2e.sh` is a manual end-to-end smoke test against
the mock and a throwaway mosquitto container (needs docker + mosquitto-clients).

## Known weak spots

- Everything below "documented" in ROADMAP §2 is from the official v1.2 PDF and community
  sources; items are **verified on a WiiM Pro Plus only** where the README says so. `mode`
  numbers for HDMI/phono/coax (Amp/Ultra) are unknown (OQ-35).
- How a slave learns its master's ip is unverified (OQ-44): `applyStatusEx` looks for a
  `*master*ip*`-like key; without it `group_master` stays empty and no mirroring happens.
- `MCUKeyShortClick` for presets 13–20 is unverified (W-14).
- `test/fixtures/capture.log` is a real `scripts/dump.js` capture (WiiM Pro Plus, fw 4.8.814734,
  wired, playing Amazon Music); `test/fixtures.test.js` pins the parsers to it. Known from it:
  `getPlayerStatus.totlen` is `0` for streaming services (duration comes from UPnP), DIDL
  `res@duration` is in milliseconds, `getPresetInfo` uses `"unknow"` placeholders,
  `GetKeyMapping` names carry a `_#~<timestamp>` suffix, wired devices report `RSSI 0`.
- The core's shutdown budget is 2 s; `UpnpClient.stop()` unsubscribes with a 2 s timeout per
  service, so a device that stopped answering may leave stale subscriptions behind (harmless,
  the WiiM expires them).
