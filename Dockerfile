FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
# --ignore-scripts: no native add-ons are needed
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY index.js config.js ./
COPY lib/ ./lib/

# UPnP events need the WiiM to reach this container's NOTIFY listener:
# run with --network host, or publish WIIM2MQTT_CALLBACK_PORT and set WIIM2MQTT_CALLBACK_HOST
# to the docker host's address.
ENV NODE_ENV=production \
    WIIM2MQTT_MQTT_URL=mqtt://localhost \
    WIIM2MQTT_NAME=wiim \
    WIIM2MQTT_CALLBACK_PORT=49200 \
    WIIM2MQTT_VERBOSITY=info

EXPOSE 49200

USER node

ENTRYPOINT ["node", "index.js"]
