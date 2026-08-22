#!/usr/bin/env node
"use strict";

let ssdp = require('node-upnp-ssdp');
let Subscription = require('node-upnp-subscription');
let parsexmlresponse  = require('parsexmlresponse');
let xml2js = require('xml2js');
let http = require('http');
let url = require('url');
let mqtt = require('mqtt');
let async = require('async');
//let winston = require('winston');
let devices = new Map();
let processed = new Set();
let subscriptionQueue = [];
/*
let log = new (winston.Logger)({
    level: 'debug',
    transports: [
        new (winston.transports.Console)({
            timestamp: function() {
                return new Date().toISOString();
            },
            formatter: function(options) {
                return options.timestamp() +' '+ options.level.toUpperCase() +' '+ (undefined !== options.message ? options.message : '') +
                    (options.meta && Object.keys(options.meta).length ? '\n\t'+ JSON.stringify(options.meta) : '' );
            }
        })
    ]
});
*/

const log = {
    trace: () => {},
    debug: console.log,
    info: console.log,
    warn: console.log,
    warning: console.log,
    error: console.error,
    fatal: console.error
}

let program = require('commander');

program
    .version(require('./package.json').version)
    .option('-u, --url <url>', 'Set the URI of the broker [mqtt://localhost]')
    .parse(process.argv);

function kvToObject(arr) {
    return arr.reduce((memo, val) => {
        memo[Object.keys(val)[0]] = val[Object.keys(val)[0]];
        return memo;
    }, {});
}

function extractProperties(message, callback) {
    let properties = message['body'] ? message['body'] : message;
    properties = properties['e:propertyset'] ? properties['e:propertyset']['e:property'] : properties;
    if (Array.isArray(properties)) {
        properties = kvToObject(properties);
    }

    const props = {}
    xml2js.parseString(properties.LastChange, (error, result) => {
        const instance = result && result.Event && result.Event.InstanceID && result.Event.InstanceID[0]
        for (let key in instance) {
            if (key !== '$') {
                if (instance[key] && instance[key][0] && instance[key][0].$) {
                    props[key] =  instance[key][0].$.val;
                }
            }
        }
        callback(props);
    });

}

function publishMetaData(topic, data) {
    const payload = {};
    for (let key in data) {
        if (key !== '$' && key !== 'res') {
            const keyParts = key.split(':');
            if (!payload[keyParts[0]]) {
                payload[keyParts[0]] = {}
            }
            payload[keyParts[0]][keyParts[1]] = data[key][0];

        }
    }
    client.publish(topic, JSON.stringify(payload), {retain:true});
}

function announceMessageFor(usn, sid) {
    let device = devices.get(usn);
    return (message) => {
        let service = device.subscriptions.get(sid);
        extractProperties(message, props => {
            const topic = `upnp/${device.description.friendlyName}/${service.serviceId.replace('urn:upnp-org:serviceId:', '')}`;

            for (let key in props) {
                if (key === 'AVTransportURIMetaData' || key === 'CurrentTrackMetaData') {
                    xml2js.parseString(props[key], (error, result) => {
                        if (!error) {
                            publishMetaData(topic + '/' + key, result && result['DIDL-Lite'] && result['DIDL-Lite'].item && result['DIDL-Lite'].item[0]);
                        }
                    });
                } else {
                    client.publish(topic + '/' + key, props[key], {retain:true});
                }
            }
        });
    };
}

function announceDiscovery(device) {
    let msg = JSON.stringify({
        available: true
    });
    client.publish(`upnp/${device.description.UDN}`, msg);
}

function announceByeBye(device) {
    let msg = JSON.stringify({
        available: false
    });
    client.publish(`upnp/${device.description.UDN}`, msg);
}

function subscribe(path, usn, callback) {
    let eventUrl = url.parse(path);
    let sub = new Subscription(eventUrl.hostname, eventUrl.port, eventUrl.path, 600);
    let deviceDescription = devices.get(usn).description;
    sub.on('error', callback);
    sub.on('subscribed', (data) => {
        if (!data.sid) {
            callback(new Error(`Received no sid for subscription to ${path}`));
        } else {
            sub.on('message', announceMessageFor(usn, data.sid));
            sub.once('error:resubscribe', (e) => {
                log.error(`Failed to resubscribe: ${deviceDescription.friendlyName} ${e.error}`);
                unsubscribe(sub, () => subscribe(path, usn, callback));
            });
            callback(null, {sid: data.sid, subscription: sub});
        }
    });
}

function subscribeAll(usn, services, callback) {
    async.eachSeries(services, (service, iterCallback) => {
        log.info(`Subscribing ${usn} (${service.serviceId})`);
        subscribe(service.path, usn, (err, data) => {
            if (err) {
                log.error(`Failed to setup subscription to ${service.path}`);
                iterCallback(err);
            } else {
                log.debug(`Subscribed to ${usn} ${service.path}`);
                devices.get(usn).subscriptions.set(data.sid, { serviceId: service.serviceId, subscription: data.subscription });
                iterCallback();
            }
        });
    }, callback);
}

function unsubscribe(subscription, iterCallback) {
    let callbackInvoked = false;

    subscription.subscription.on('unsubscribed', (data) => {
        if (!callbackInvoked) {
            callbackInvoked = true;
            iterCallback();
        }
    });
    subscription.subscription.on('error:unsubscribe', (err) => {
        if (!callbackInvoked) {
            callbackInvoked = true;
            if (err) {
                log.error(err);
            } else {
                log.error(`Unknown error unsubscribing ${subscription.serviceId}`);
            }
            iterCallback();
        }
    });
    subscription.subscription.unsubscribe();
}

function unsubscribeAll(usn, callback) {
    let device = devices.get(usn);
    announceByeBye(device);
    devices.delete(usn);
    processed.delete(device.location);
    async.each(Array.from(device.subscriptions.keys()), (sid, iterCallback) => {
        let subscription = device.subscriptions.get(sid);
        log.info(`Unsubscribing ${sid} (${subscription.serviceId})`);
        unsubscribe(subscription, iterCallback);
    }, callback);
}

function unsubscribeAllSync(usn) {
    let device = devices.get(usn);
    for (let sid of device.subscriptions.keys()) {
        let subscription = device.subscriptions.get(sid);
        log.info(`Unsubscribing ${sid} (${subscription.serviceId})`);
        subscription.subscription.unsubscribe();
    }
}

function findServices(device, location) {
    let services = [];
    function addService(service) {
        if (service.eventSubURL) {
            let path = url.resolve(location, service.eventSubURL);
            let serviceId = service.serviceId;
            services.push({ serviceId, path });
        }
    }
    if (device.serviceList && device.serviceList.service) {
        if (Array.isArray(device.serviceList.service)) {
            for (let service of device.serviceList.service) {
                addService(service);
            }
        } else {
            addService(device.serviceList.service);
        }
    }
    return services;
}

function unprocess(usn, callback) {
    if (devices.has(usn)) {
        unsubscribeAll(usn, (err, data) => {
            if (err) {
                callback(err);
            } else {
                log.info(`Removing ${usn} from devices`);
                callback();
            }
        });
    } else {
        callback();
    }
}

function processDiscovery(discovery, callback) {
    if (!processed.has(discovery.location)) {
        processed.add(discovery.location);
        let descriptorUrl = url.parse(discovery.location);
        let request = {
                hostname:descriptorUrl.hostname,
                port: descriptorUrl.port,
                path: descriptorUrl.path,
                headers: {
                        'User-Agent': 'SKY_skyplus'
                },
        };
        http.get(request, parsexmlresponse((err, data) => {
            if (err) {
                log.error(`${discovery.server}@${discovery.location} [${discovery.usn}]: ${err}`);
                processed.delete(discovery.location);
                callback(err);
            } else if (data) {
                if (data.root) {
                    devices.set(discovery.usn, { location: discovery.location, description: data.root.device, subscriptions: new Map() });
                    announceDiscovery(devices.get(discovery.usn));
                    let services = findServices(devices.get(discovery.usn).description, discovery.location, discovery.usn);
                    subscribeAll(discovery.usn, services, callback);
                } else {
                    log.error(new Error(`Failed to parse description of ${discovery.server} at ${discovery.location}`));
                    callback();
                }
            } else {
                log.error(new Error(`Failed to download description of ${discovery.server}: returned no data`));
                callback();
            }
        })).on('error', (err) => {
            log.error(`${discovery.server}@${discovery.location} [${discovery.usn}]: ${err}`);
            processed.delete(discovery.location);
            callback(err);
        });
    } else {
        callback();
    }
}

function processQueue() {
    let discoveredDevice = subscriptionQueue.shift();
    if (discoveredDevice) {
        processDiscovery(discoveredDevice, (err, data) => {
            if (err) {
                log.error(err);
                log.warn('Rolling back subscriptions');
                unprocess(discoveredDevice.usn, (err, data) => {
                    setTimeout(() => subscriptionQueue.push(discoveredDevice), 60000);
                    processQueue();
                });
            } else {
                processQueue();
            }
        });
    } else {
        setTimeout(processQueue, 1000);
    }
}

function unsubscribeAllDevices() {
    try {
        for (let usn of devices.keys()) {
            unsubscribeAllSync(usn);
        }
        return true;
    } catch (error) {
        log.error('unsubscribeAllDevices Exception');
        log.error(error.stack);
        return false;
    }
}

function handleException(e) {
    log.error(e.stack);
    unsubscribeAllDevices();
    process.exit(1);
}

process.title = 'upnp-sub-mqtt';

process.stdin.resume();//so the program will not close instantly

process.on('exit', handleException);
process.on('SIGINT', handleException);
process.on('uncaughtException', handleException);

ssdp.on('DeviceFound', (discovery) => {
    subscriptionQueue.push(discovery)
});
ssdp.on('DeviceAvailable', (discovery) => {
    subscriptionQueue.push(discovery)
});
ssdp.on('DeviceUpdate', (discovery) => {
    unprocess(discovery.usn, (err) => {
        if (err) {
            log.error(`Error unprocessing after device update ${discovery.usn}: ${err}`)
        }
    });
    processDiscovery(discovery, (err) => {
        if (err) {
            log.error(`Error processing ${discovery.usn}: ${err}`)
        }
    });
});
ssdp.on('DeviceUnavailable', (discovery) => {
    unprocess(discovery.usn, (err) => {
        if (err) {
            log.error(`Error unprocessing after device unavailable: ${discovery.usn}: ${err}`)
        }
    });
});

let client = mqtt.connect(program.url || process.env.MQTTHOST || 'mqtt://localhost');
log.info(`Connecting: ${client.options.href}`);

client.on('connect', (connack) => {
    log.info('Connected');
    if (!connack.sessionPresent) {
        setTimeout(processQueue, 1000);
        ssdp.mSearch();
    }
});

client.on('error', (err) => {
    log.error(`MQTT Client Error: ${err}`);
})
