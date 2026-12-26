# Changelog

## 1.1.3

### Security

- **`ws` 8.23.4 and `ip-address` 10.7.8 in the Docker image.** The versions locked until now have
  known vulnerabilities; the one rated high is memory exhaustion in `ws` through unbounded automatic
  pong responses ([GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)). The
  practical risk is small: both packages come in through the MQTT client, `ws` is used only
  when the broker URL is `ws://` or `wss://` and then talks to your own broker only, `ip-address` only
  behind a SOCKS proxy. A new installation from npm already resolves the fixed versions; an existing
  one gets them when it is updated to this release.
- **`fast-xml-parser` 5 instead of 4**, for npm installations and the Docker image. The two known
  vulnerabilities of the older versions
  ([GHSA-7cfw-w2rf-f3jc](https://github.com/advisories/GHSA-7cfw-w2rf-f3jc),
  [GHSA-474x-hrwr-fgx4](https://github.com/advisories/GHSA-474x-hrwr-fgx4)) are in functions this
  adapter does not use (XML validation and `stopNodes`), so it was not affected; `npm audit` no
  longer reports them.

### Fixed

- A UPnP answer or event with more than 1000 escaped characters (a long preset list, for example)
  was refused with "Entity expansion limit exceeded", a limit of `fast-xml-parser` 4. It is read now.

No topic or option changes. The recorded answers of a WiiM Pro Plus are read exactly as before.

## 1.1.2

### Fixed

- **Home Assistant logged "Invalid image URL" every time playback stopped.** The album art image
  entity read its URL from `status/album_art`, which is empty while nothing plays (or the track
  has no cover); Home Assistant refuses an empty URL, logs an error and keeps showing the last
  cover. The entity now reads the URL from the new `status/album_art_url`, which carries the last
  cover URL and never goes empty, and is unavailable while `album_art` is empty — no error, and no
  stale cover shown as current. `status/album_art` itself is unchanged.

### Added

- `status/album_art_url` (retained): the last cover URL the device reported; unlike `album_art` it
  is not cleared when playback stops.

## 1.1.1

### Fixed

- **Home Assistant refused every device this adapter published.** The availability entries of the
  discovery payload carried `avty_tpl`. Inside an entry of an `availability` list
  that key expands to `availability_template`, which Home Assistant's schema for such an entry does
  not allow (there the template is `val_tpl`), and the device payload is validated as a whole: HA
  logged "Invalid MQTT device discovery payload" through
  `homeassistant.components.mqtt.discovery` and created nothing of the device. Found on lgtv2mqtt
  ([#20](https://github.com/hobbyquaker/lgtv2mqtt/issues/20)), fixed in `mqtt-interfaces-core`
  0.15.2.
  **After updating**, clear the retained discovery messages once so nothing of the refused payloads
  is left behind (`mosquitto_sub -t 'homeassistant/device/#' -v` shows them; an empty retained
  message on such a topic removes it).
- The core moves from 0.9 to 0.15.2 with this release.

## 1.1.0

### Added

- **Finding the device**: `--discover` searches for UPnP media renderers (SSDP) and keeps the
  ones whose description names LinkPlay — printing the device's name, model and address;
  `--discover-json` for JSON, `--discover-timeout` for how long it listens. `-a auto` runs the
  same scan at start and uses what it found, refusing to start when none or several answer.
- `--discover-address` for a WiiM on another VLAN, which SSDP does not reach: name the device or
  a range, and port 49152 is checked over TCP instead.

- `-a auto` takes the device's dns name when it has one that round-trips, so a new dhcp lease does
  not break the instance; `--discover-ip` pins the address. `--install -a auto` persists what was
  found instead of scanning on every service start.
- `--config-schema` marks `address` with `x-discover: "network"` for she's Add-instance flow.

### Changed

- Requires mqtt-interfaces-core ^0.9.0 (the scanning lives there).

## 1.0.2

- mqtt-interfaces-core 0.8: the instance publishes `<name>/maintenance/stats` (memory, CPU share, event loop lag) every 60 s — `--stats-interval`, 0 = off; she shows it on the Instances tab.

## 1.0.1

- `mqttInterfaces.needs` uses the vocabulary the core documents now: `network` (was ["network-host"]) — shown as badges in she's catalog.
- Package description without the Home Assistant discovery clause (discovery is a given for adapters on the core).

## 1.0.0

wiim2mqtt now runs on [mqtt-interfaces-core](https://github.com/hobbyquaker/mqtt-interfaces-core)
(mqtt-smarthome spec 2.x), like the other adapters of the fleet. Status and set items are
unchanged; see "Upgrading from 0.1" in the README.

### Breaking

- Status payloads are `{val, ts, lc}` JSON by default (`--no-json-payloads` for plain values).
  `album_art_data` stays raw bytes.
- `<name>/get/<what>` is gone; an explicit refresh is `<name>/set/refresh` with the same payload
  (`status`, `presets`, `device`, `group`, `metadata`; empty = `status`). The core subscribes to
  `set/#` and `maintenance/set/+` only.
- `<name>/info` follows the core convention (`name`, `version`, `spec`, `node`, `host`, `pid`,
  `started`, `maintenance`, plus `address`, `api` and the `device` block); `uptime` and the
  one-minute re-publish are gone — it is re-published when the device facts change.
- `--probe` is removed (it would have shown up as an instance option in the config schema);
  `node scripts/dump.js <address>` prints the device identity and much more.
- `--address` is always required; `--api-url` only overrides the derived `https://<address>`.
- The systemd template unit is the core's (shared `/etc/mqtt-interfaces/broker.env`, state
  directory `/var/lib/wiim2mqtt/<name>`, `Restart=always`): re-run `--install` once per
  instance. The env file and the per-instance callback port are kept.

### Added

- `<name>/maintenance/set/loglevel` and `…/restart` (`--no-maintenance` disables).
- `--config-schema` (JSON Schema of the options, `x-env`/`x-secret`), `--mqtt-client-id-prefix`,
  `--mqtt-tls-ca`, `MQTT_URL`/`MQTT_USERNAME`/`MQTT_PASSWORD`/`MQTT_TLS_CA` fallback variables,
  the `mqttInterfaces` package field and the `mqtt-interfaces` keyword — everything she's
  Services page needs to list, install, configure and restart instances.
- `--upnp-port` and `--callback-port` are range-checked.
- Tests: config schema, CLI (`--config-schema`, `--help`, validation), installer port assignment,
  payload conventions.

### Changed

- `lib/payload.js`, `lib/log.js` and the MQTT/CLI/installer code are replaced by the core;
  `mqtt` and `yargs` are no longer direct dependencies (`fast-xml-parser` stays).
- Home Assistant discovery is built with the core's `entity()`; device id and unique ids are
  unchanged.
- `deploy.sh` runs the tests first and ships `file:` dependencies (an unreleased core checkout).

## 0.1.1 — 2026-08-22

First published release (0.1.0 was never published).

Initial release. Replaces the Node-RED flows + `upnp-sub-mqtt` setup kept in `prior-art/`.

- Hybrid transport: UPnP GENA events for state, LinkPlay HTTP API for commands, seeding and
  adaptive fallback polling; event-health tracking with automatic re-subscription.
- Friendly snake_case topics (`play_state`, `source`, `volume`, `mute`, track metadata incl.
  `quality`/`sample_rate`/`bit_depth`/`bitrate`, `repeat`/`shuffle`, queue, presets, multiroom
  role), locally interpolated `position`.
- Commands: volume/mute, transport, seek, source, repeat/shuffle, presets by number or name,
  multiroom join/leave/ungroup/kick, reboot, raw `cmd` behind `--raw-set`.
- Home Assistant discovery (device-based) on by default.
- `--json-payloads`, `WIIM2MQTT_*` env vars, `--install` as systemd template service
  `wiim2mqtt@<name>`, Docker image, `--probe`, `scripts/dump.js`.
