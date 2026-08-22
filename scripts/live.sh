#!/usr/bin/env bash
# Run wiim2mqtt against a real device with a throwaway mosquitto broker and print everything
# the broker sees. Optionally send set commands first.
# Usage: scripts/live.sh <address> [item value ...]
#   scripts/live.sh 192.168.1.30
#   scripts/live.sh 192.168.1.30 volume 20 mute false preset 1
set -u
cd "$(dirname "$0")/.."

ADDRESS="${1:?usage: scripts/live.sh <address> [item value ...]}"
shift
PORT=18884
NAME=wiim2mqtt-live
TMP=$(mktemp -d)
trap 'kill $APP $SUB 2>/dev/null; docker rm -f $NAME >/dev/null 2>&1; rm -rf "$TMP"' EXIT

printf 'listener 1883\nallow_anonymous true\n' > "$TMP/mosquitto.conf"
docker run -d --rm --name $NAME -p $PORT:1883 \
    -v "$TMP/mosquitto.conf:/mosquitto/config/mosquitto.conf" eclipse-mosquitto:2 >/dev/null
sleep 2

mosquitto_sub -h 127.0.0.1 -p $PORT -t 'wiim/#' -v &
SUB=$!

WIIM2MQTT_VERBOSITY=debug node index.js --address "$ADDRESS" -u mqtt://127.0.0.1:$PORT "${EXTRA_ARGS:-}" &
APP=$!
sleep 6

while [[ $# -ge 2 ]]; do
    echo ">>> set/$1 = $2"
    mosquitto_pub -h 127.0.0.1 -p $PORT -t "wiim/set/$1" -m "$2"
    shift 2
    sleep 2
done

echo ">>> running; press ctrl-c to stop"
wait $APP
