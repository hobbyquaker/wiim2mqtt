# Changelog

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
