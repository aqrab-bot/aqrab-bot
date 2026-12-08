'use strict';
function configured() { return false; }
async function sendText(to, text) {
  console.log('[would-send]', to, '::', String(text).replace(/\n/g, ' / '));
  return { simulated: true };
}
async function start() {}
module.exports = { sendText, configured, start };
