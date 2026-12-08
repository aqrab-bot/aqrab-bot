'use strict';
// WhatsApp transport switch. The bot core never talks to a specific transport:
// it calls transport.send() and receives messages through transport.start().
// META route:      TRANSPORT=meta          (official Cloud API webhook)
// UNOFFICIAL route: TRANSPORT=whatsapp-web (linked device, QR / pairing code)
// local testing:    TRANSPORT=none
const MODE = (process.env.TRANSPORT || 'meta').toLowerCase();

let impl;
if (MODE === 'whatsapp-web' || MODE === 'baileys' || MODE === 'web') impl = require('./whatsapp-web');
else if (MODE === 'none') impl = require('./null-transport');
else impl = require('./whatsapp');

module.exports = {
  mode: MODE,
  configured: () => (typeof impl.configured === 'function' ? impl.configured() : true),
  send: (to, text) => impl.sendText(to, text),
  start: (handlers) => (typeof impl.start === 'function' ? impl.start(handlers) : Promise.resolve()),
  status: () => (typeof impl.status === 'function' ? impl.status() : {}),
  restart: (typeof impl.restart === 'function' ? () => impl.restart() : undefined),
};
