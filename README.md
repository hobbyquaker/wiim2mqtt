# wiim2mqtt

[![npm](https://img.shields.io/npm/v/wiim2mqtt.svg)](https://www.npmjs.com/package/wiim2mqtt)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> Control WiiM audio streamers via MQTT

Connects to a WiiM (Pro, Pro Plus, Mini, Amp, Ultra — all LinkPlay based) over UPnP
events and the LinkPlay HTTP API and bridges it to an MQTT broker, following the
[mqtt-smarthome](https://github.com/mqtt-smarthome/mqtt-smarthome) architecture. Announces
the device to Home Assistant via MQTT discovery.

State changes (play/pause, track, volume, …) arrive as UPnP events within milliseconds;
the HTTP API is used for commands, for everything UPnP does not expose (presets, device
info, multiroom) and as a polling fallback when events are not available.

## Install

```
npm install -g wiim2mqtt
```

Requires Node.js >= 20.19.

## Usage

```
wiim2mqtt --address <wiim-ip> --mqtt-url mqtt://<broker>
```

```
Options:
  -a, --address            ip or hostname of the wiim                               [string]
      --api-url            base url of the http api (default https://<address>)     [string]
  -u, --mqtt-url, --url    mqtt broker url                [string] [default: "mqtt://localhost"]
      --mqtt-username      mqtt broker username                                     [string]
      --mqtt-password      mqtt broker password                                     [string]
  -n, --name               instance name. used as mqtt client id and as prefix for topics
                                                                  [string] [default: "wiim"]
      --json-payloads      publish status as JSON {"val": ..., "ts": ..., "lc": ...}
                                                                  [boolean] [default: false]
      --ha-discovery       publish Home Assistant MQTT discovery (--no-ha-discovery to
                           disable and clear)                      [boolean] [default: true]
      --ha-prefix          Home Assistant discovery prefix   [string] [default: "homeassistant"]
      --raw-set            accept raw http api commands on <name>/set/cmd
                           (unrestricted remote api!)             [boolean] [default: false]
      --upnp               subscribe to upnp events (--no-upnp = polling only)
                                                                   [boolean] [default: true]
      --upnp-port          port of the upnp interface on the device  [number] [default: 49152]
      --callback-host      address the wiim uses to reach the upnp event listener
                           (docker/wsl/multi-homed hosts). Default: auto            [string]
      --callback-port      fixed port of the upnp event listener. Default: random free port
                                                                       [number] [default: 0]
      --poll-interval      seconds between http status polls while playing when upnp events
                           are unavailable                             [number] [default: 1]
      --position-interval  seconds between status/position updates while playing (0 = off)
                                                                       [number] [default: 1]
      --album-art-data     also publish the cover image bytes on status/album_art_data
                                                                  [boolean] [default: false]
  -v, --verbosity          log level  [string] [choices: "error", "warn", "info", "debug"]
      --install            install as systemd service wiim2mqtt@<name>. needs root [boolean]
      --uninstall          remove the systemd service wiim2mqtt@<name>. needs root [boolean]
      --probe              print name, model, firmware, uuid and mac of the device and exit
      --version            Show version number                                     [boolean]
  -h, --help               Show help                                               [boolean]
```

Every option can also be set via environment variable with the prefix `WIIM2MQTT_`, e.g.
`WIIM2MQTT_ADDRESS=192.168.1.30 WIIM2MQTT_MQTT_URL=mqtt://broker wiim2mqtt`.

### UPnP events and the callback listener

The WiiM pushes state changes to an HTTP listener that wiim2mqtt opens (UPnP GENA). The
device must be able to reach it:

- the listener address is detected automatically (the interface that routes to the WiiM);
  override it with `--callback-host` on multi-homed hosts, WSL or Docker bridge networks.
- the port is random unless `--callback-port` is given. `--install` assigns a fixed port
  per instance (49200, 49201, …) so firewall rules stay stable.
- If no event arrives within 30 s of subscribing, wiim2mqtt logs a warning naming the
  callback URL, keeps working with HTTP polling (`status/upnp` = `polling`) and retries the
  subscription in the background. `--no-upnp` turns the listener off altogether.

### Run as a systemd service

```
sudo wiim2mqtt --install --name wiim --address 192.168.1.30 --mqtt-url mqtt://192.168.1.2
```

`--install` creates a system user `wiim2mqtt`, writes the given options to
`/etc/wiim2mqtt/<name>.env` (`WIIM2MQTT_*` variables — edit and
`systemctl restart wiim2mqtt@<name>` to change), installs the template unit
`/etc/systemd/system/wiim2mqtt@.service` and enables + starts `wiim2mqtt@<name>`. The
instance name is the `--name` option, i.e. the MQTT topic prefix.
Logs: `journalctl -u wiim2mqtt@<name> -f`.

**Several devices**: run `--install` once per device with a different `--name` — each
becomes its own instance with its own config, topic prefix and callback port:

```
sudo wiim2mqtt --install --name wiim-living  --address 192.168.1.30 --mqtt-url mqtt://broker
sudo wiim2mqtt --install --name wiim-kitchen --address 192.168.1.31 --mqtt-url mqtt://broker
systemctl status 'wiim2mqtt@*'
```

`sudo wiim2mqtt --uninstall --name wiim-kitchen` removes one instance.

### Docker

```
docker run -d --name wiim2mqtt --network host \
  -e WIIM2MQTT_ADDRESS=192.168.1.30 \
  -e WIIM2MQTT_MQTT_URL=mqtt://broker \
  ghcr.io/hobbyquaker/wiim2mqtt
```

`--network host` lets the WiiM reach the event listener. With a bridge network instead,
publish the port and tell the adapter the host's address:
`-p 49200:49200 -e WIIM2MQTT_CALLBACK_PORT=49200 -e WIIM2MQTT_CALLBACK_HOST=<docker-host-ip>`.

## Topics

`<name>` defaults to `wiim`.

### `<name>/connected`

Retained. `0` = not connected to the broker (set via last will), `1` = connected to the
broker but the WiiM's HTTP API is unreachable, `2` = connected to both. Whether UPnP events
are flowing is reported separately in `status/upnp`.

### `<name>/status/<item>`

Retained status reports (plain values; lists as JSON arrays). Published on start and
whenever the device reports a change (also when changed via the WiiM app, AirPlay, …). With
`--json-payloads` every status is `{"val": <value>, "ts": <ms received>, "lc": <ms last changed>}`.

| item                                                                                | type     | set | notes                                                                                                                                                                       |
| ----------------------------------------------------------------------------------- | -------- | --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `play_state`                                                                        | string   | yes | `playing`, `paused`, `stopped`, `loading`                                                                                                                                   |
| `source`                                                                            | string   | yes | `wifi`, `airplay`, `dlna`, `spotify`, `tidal`, `bluetooth`, `line_in`, `optical`, `usb`, `hdmi`, `coaxial`, `phono`, `multiroom`; only the ones in `source_list` can be set |
| `source_list`                                                                       | string[] |     | selectable sources                                                                                                                                                          |
| `volume`                                                                            | int      | yes | 0–100                                                                                                                                                                       |
| `mute`                                                                              | bool     | yes |                                                                                                                                                                             |
| `title`, `artist`, `album`, `album_art`                                             | string   |     | empty while stopped; `album_art` is the URL the device reports                                                                                                              |
| `album_art_data`                                                                    | bytes    |     | the cover image itself, only with `--album-art-data`                                                                                                                        |
| `quality`, `sample_rate`, `bit_depth`, `bitrate`, `origin_source`                   | mixed    |     | e.g. `LOSSLESS`, `44100`, `16`, `1411`, `Tidal` (depends on the source)                                                                                                     |
| `duration`                                                                          | int      |     | seconds                                                                                                                                                                     |
| `position`                                                                          | int      | yes | seconds, **not retained**, published every `--position-interval` s while playing (interpolated locally)                                                                     |
| `repeat`                                                                            | string   | yes | `off`, `one`, `all`                                                                                                                                                         |
| `shuffle`                                                                           | bool     | yes |                                                                                                                                                                             |
| `queue_index`, `queue_length`                                                       | int      |     | position in / length of the device's play queue                                                                                                                             |
| `preset_list`, `preset_max`                                                         | JSON     |     | `[{number, name, source, pic}]` and the number of preset slots                                                                                                              |
| `group_role`, `group_master`, `group_slaves`                                        | mixed    |     | `standalone` / `master` / `slave`, the master's ip, `[{name, ip, uuid}]`                                                                                                    |
| `device_name`, `model`, `firmware`, `update_available`, `rssi`, `ip`, `mac`, `uuid` | mixed    |     | device info, refreshed every 60 s                                                                                                                                           |
| `upnp`                                                                              | string   |     | `events` (UPnP events drive the state), `polling` (events unavailable, polling), `off` (`--no-upnp`)                                                                        |

### `<name>/set/<item>`

Change requests. Payload is a plain value or mqtt-smarthome style JSON (`{"val": 12}`).
Booleans accept `true/false`, `1/0`, `on/off`.

| item                                      | payload                        | notes                                                                          |
| ----------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------ |
| `volume`                                  | 0–100                          |                                                                                |
| `volume_up`, `volume_down`                | optional step (default 5)      |                                                                                |
| `mute`                                    | bool                           |                                                                                |
| `play`                                    | empty, or a stream URL         | resume, or play the given URL                                                  |
| `pause`, `stop`, `next`, `prev`, `toggle` | any                            |                                                                                |
| `play_state`                              | `playing`, `paused`, `stopped` |                                                                                |
| `seek` / `position`                       | seconds or `mm:ss`             |                                                                                |
| `source`                                  | name from `source_list`        |                                                                                |
| `repeat`                                  | `off`, `one`, `all`            |                                                                                |
| `shuffle`                                 | bool                           |                                                                                |
| `preset`                                  | number or name                 | 1..`preset_max`; names from `preset_list` (case-insensitive)                   |
| `join`                                    | ip of the master               | this device joins the master's group                                           |
| `leave`                                   | any                            | this device leaves its group (sent to the master)                              |
| `ungroup`                                 | any                            | dissolve the group this device masters                                         |
| `kick`                                    | ip or name of a slave          |                                                                                |
| `reboot`                                  | `true`                         |                                                                                |
| `cmd`                                     | raw http api command           | only with `--raw-set`; the response goes to `status/cmd_result` (not retained) |

```
mosquitto_pub -t wiim/set/volume -m 12
mosquitto_pub -t wiim/set/preset -m "Radio One"
mosquitto_pub -t wiim/set/source -m bluetooth
mosquitto_pub -t wiim/set/repeat -m all
```

Every set is verified by re-reading the affected items after 500 ms; a set that changed
nothing is logged as a warning.

### `<name>/get/<item>`

Explicit refresh: `status`, `presets`, `device`, `group`, `metadata`.

### `<name>/info`

Retained JSON: adapter name/version, node version, host, pid, uptime, the device's name,
model, firmware, uuid, mac, ip and the current state source (`upnp`).

## Home Assistant

MQTT discovery is on by default (HA ≥ 2024.11, device-based discovery). The WiiM appears
as one device with: volume (number), mute and shuffle (switches), source / repeat / preset
(selects), play/pause/stop/next/previous buttons, sensors for play state, title, artist,
album, quality, sample rate, bit depth, bitrate, an album art image entity, a firmware
update entity and diagnostic sensors. Availability follows `<name>/connected`.

`--no-ha-discovery` disables discovery and removes the device announcement on startup;
`--ha-prefix` changes the discovery prefix. HA has no MQTT media player platform; a payload
for a community media player component is planned.

## Verification status

Developed against a **WiiM Pro Plus** (firmware 4.8.814734). Other models share the platform but may differ in
available sources (`hdmi`, `phono`, `coaxial` on Amp/Ultra) and in details of the API.
`node scripts/dump.js <address> --listen 20` prints a read-only dump of your device (api
responses, UPnP description, 20 s of events) — attach it to issues about missing or wrong
items. `wiim2mqtt --probe -a <address>` prints the device identity.

## License

MIT © Sebastian Raff
