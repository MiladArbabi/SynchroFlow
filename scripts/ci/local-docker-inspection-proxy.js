#!/usr/bin/env node
'use strict';
// Narrow read-only Docker inspection broker for the local disposable harness.
// Test processes reach only this socket; the host Docker socket stays inside the broker.
const http = require('node:http');
const fs = require('node:fs');

function allowedPaths(env) {
  const ids = [env.RC1_POSTGRES_ID, env.RC1_RUNNER_ID, env.RC1_NETWORK_ID];
  if (!ids.every(id => /^[0-9a-f]{64}$/.test(id || ''))) throw new Error('RC1_BROKER_IDENTITY_INVALID');
  return new Set([
    `/containers/${env.RC1_POSTGRES_ID}/json`,
    `/containers/${env.RC1_RUNNER_ID}/json`,
    `/containers/${env.RC1_RUNNER_ID.slice(0, 12)}/json`,
    `/networks/${env.RC1_NETWORK_ID}`,
  ]);
}

function createBroker({ env = process.env, upstream = '/host-docker.sock' } = {}) {
  const allowed = allowedPaths(env);
  return http.createServer((request, response) => {
    const hasBody = request.headers['content-length'] && request.headers['content-length'] !== '0'
      || request.headers['transfer-encoding'];
    if (request.method !== 'GET' || hasBody || !allowed.has(request.url)) {
      response.writeHead(403); response.end(); request.resume(); return;
    }
    const proxied = http.get({ socketPath: upstream, path: request.url, timeout: 5000 }, incoming => {
      response.writeHead(incoming.statusCode || 502, { 'content-type': 'application/json' });
      incoming.pipe(response);
    });
    proxied.on('error', () => { if (!response.headersSent) response.writeHead(502); response.end(); });
    proxied.on('timeout', () => proxied.destroy(new Error('timeout')));
  });
}

module.exports = { allowedPaths, createBroker };

if (require.main === module) {
  const socket = process.env.RC1_BROKER_SOCKET || '/broker/docker.sock';
  const server = createBroker({ upstream: process.env.RC1_UPSTREAM_SOCKET || '/host-docker.sock' });
  try { fs.unlinkSync(socket); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  server.listen(socket, () => fs.chmodSync(socket, 0o666));
}
