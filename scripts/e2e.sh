#!/usr/bin/env bash
# Manual end-to-end smoke test: starts a throwaway mosquitto broker in docker and the mock
# WiiM (scripts/mock-wiim.js), runs wiim2mqtt against both and checks topic lifecycle, status
# publishing, upnp events and set handling.
# Usage: scripts/e2e.sh   (needs docker and mosquitto-clients)
set -u
cd "$(dirname "$0")/.."

PORT=18883
APIPORT=18080
UPNPPORT=49160
NAME=wiim2mqtt-e2e
TMP=$(mktemp -d)
trap 'kill $APP $SUB $MOCK 2>/dev/null; docker rm -f $NAME >/dev/null 2>&1; rm -rf "$TMP"' EXIT

printf 'listener 1883\nallow_anonymous true\n' > "$TMP/mosquitto.conf"
docker run -d --rm --name $NAME -p $PORT:1883 \
    -v "$TMP/mosquitto.conf:/mosquitto/config/mosquitto.conf" eclipse-mosquitto:2 >/dev/null
sleep 2

node scripts/mock-wiim.js $APIPORT $UPNPPORT > "$TMP/mock.log" 2>&1 &
MOCK=$!
sleep 1

mosquitto_sub -h 127.0.0.1 -p $PORT -t 'wiim/#' -t 'homeassistant/#' -v > "$TMP/sub.log" 2>&1 &
SUB=$!

WIIM2MQTT_VERBOSITY=debug node index.js --address 127.0.0.1 --api-url http://127.0.0.1:$APIPORT \
    --upnp-port $UPNPPORT --callback-host 127.0.0.1 -u mqtt://127.0.0.1:$PORT --raw-set --position-interval 1 > "$TMP/app.log" 2>&1 &
APP=$!
sleep 4

pub() { mosquitto_pub -h 127.0.0.1 -p $PORT -t "$1" -m "$2"; }
pub wiim/set/volume 42
pub wiim/set/volume '{"val": 7}'
pub wiim/set/volume loud
pub wiim/set/mute 1
pub wiim/set/mute off
pub wiim/set/pause ''
pub wiim/set/play ''
pub wiim/set/next ''
pub wiim/set/repeat all
pub wiim/set/shuffle true
pub wiim/set/source bluetooth
pub wiim/set/source spotify
pub wiim/set/preset jazz
pub wiim/set/preset 99
pub wiim/set/seek 42
pub wiim/set/cmd getStatusEx
pub wiim/set/unknown_item 1
pub wiim/set/refresh presets
pub wiim/set ''
sleep 3

kill -TERM $APP
wait $APP
echo "app exit=$?"
sleep 1

echo '--- app log'
sed -E 's/\x1b\[[0-9;]*m//g' "$TMP/app.log" | cut -c25- | grep -v 'position' | head -200
echo '--- mock log'
head -80 "$TMP/mock.log"
echo '--- broker saw'
grep -v 'status/position' "$TMP/sub.log" | cut -c1-200
