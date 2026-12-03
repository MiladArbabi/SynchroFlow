#!/usr/bin/env node
'use strict';

// CI-only Linux namespace supervisor. Root owns setup, inspection and teardown;
// database commands and their descendants have no capabilities, supplementary
// groups, elevation or inherited network descriptors. Never changes host rules.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');
// Compare JSON structure independently of VM prototypes and property order.
function equal(a, b) {
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a).sort(), other = Object.keys(b).sort();
  return keys.length === other.length && keys.every((k, i) => k === other[i] && equal(a[k], b[k]));
}
const SYSTEM_PATH = '/usr/sbin:/usr/bin:/sbin:/bin';
const fail = () => { throw new Error('TEST_NETWORK_ISOLATION_REJECTED'); };
const check = value => { if (!value) fail(); };
const cleanRootEnv = () => ({ PATH: SYSTEM_PATH, LANG: 'C.UTF-8' });
const namespaceAt = file => 'net:[' + fs.statSync(file).ino + ']';
const idPattern = /^[0-9]+_[0-9]+$/;
function locations(id) {
  check(idPattern.test(id || ''));
  const dir = '/run/sf-test-network-' + id;
  return { dir, helper: dir + '/helper.js', config: dir + '/config.json',
    socket: dir + '/facts.sock', namespace: 'sf_test_' + id, table: 'auth_oauth_' + id };
}
function run(file, args, input) {
  return execFileSync(file, args, { env: cleanRootEnv(), encoding: 'utf8',
    input, timeout: 15000, maxBuffer: 4 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
}
const docker = args => JSON.parse(run('/usr/bin/docker', args));
const ns = (c, command, args = [], input) => run('/usr/sbin/ip',
  ['netns', 'exec', locations(c.id).namespace, command, ...args], input);
function owned(file, directory = false) {
  const s = fs.lstatSync(file);
  check(s.uid === 0 && !(s.mode & 0o022) && !s.isSymbolicLink()
    && (directory ? s.isDirectory() : s.isFile()));
}
function config(id, requireHelper = true) {
  const p = locations(id);
  owned(p.dir, true); owned(p.config); if (requireHelper) owned(p.helper);
  const c = JSON.parse(fs.readFileSync(p.config, 'utf8'));
  check(c.id === id);
  return c;
}
function journal(c) {
  const p = locations(c.id);
  owned(p.dir, true);
  const temporary = p.config + '.' + require('node:crypto').randomUUID();
  const fd = fs.openSync(temporary, 'wx', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(c)); fs.fsyncSync(fd); }
  finally { fs.closeSync(fd); }
  fs.renameSync(temporary, p.config);
  const directory = fs.openSync(p.dir, 'r');
  try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
}
function publishHelper(destination, io = fs) {
  const temporary = destination + '.' + require('node:crypto').randomUUID();
  io.copyFileSync(__filename, temporary, fs.constants.COPYFILE_EXCL);
  io.chmodSync(temporary, 0o644);
  const fd = io.openSync(temporary, 'r');
  try { io.fsyncSync(fd); } finally { io.closeSync(fd); }
  io.renameSync(temporary, destination); // recovery sees an absent or complete helper
}
function recoveryHelper(source, fallback, exists = fs.existsSync, validate = owned) {
  // Absence is valid both before publication and after a stopped setup attempt.
  // Root-run still requires a complete immutable helper and phase=ready.
  if (!exists(source)) return fallback;
  validate(source); return source;
}
const match = (left, right) => ({ match: { op: '==', left, right } });
function expressions(ip, device) {
  return [
    [match({ meta: { key: 'oifname' } }, 'lo'),
      match({ payload: { protocol: 'ip', field: 'daddr' } }, '127.0.0.1'), { accept: null }],
    [match({ meta: { key: 'oifname' } }, 'lo'),
      match({ payload: { protocol: 'ip6', field: 'daddr' } }, '::1'), { accept: null }],
    [match({ meta: { key: 'oifname' } }, device),
      match({ payload: { protocol: 'ip', field: 'daddr' } }, ip),
      match({ payload: { protocol: 'tcp', field: 'dport' } }, 5432),
      { counter: {} }, { accept: null }],
    ...['ipv4', 'ipv6'].map(family => [match({ meta: { key: 'nfproto' } }, family),
      { counter: {} }, { drop: null }]),
  ];
}
function verifyService(container, network, id, administrator) {
  check(/^[0-9a-f]{64}$/.test(id || '') && container.Id === id && container.State.Running
    && /^postgres:(16|17)$/.test(container.Config.Image)
    && container.Config.Labels?.['synchroflow.disposable-test'] === '1'
    && Object.hasOwn(container.HostConfig.Tmpfs || {}, '/var/lib/postgresql/data')
    && container.Mounts.every(m => m.Type === 'tmpfs')
    && container.Config.Env.includes('POSTGRES_USER=' + administrator));
  const attached = Object.values(container.NetworkSettings.Networks);
  check(attached.length === 1);
  const endpoint = attached[0];
  check(net.isIPv4(endpoint.IPAddress) && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(endpoint.IPAddress)
    && network.Id === endpoint.NetworkID && network.Driver === 'bridge'
    && network.Containers[id]?.IPv4Address.split('/')[0] === endpoint.IPAddress);
  return endpoint;
}
function verifyPolicy(policy, id, ip, device) {
  const p = locations(id);
  const rows = policy.nftables;
  const tables = rows.filter(x => x.table).map(x => x.table);
  const chains = rows.filter(x => x.chain).map(x => x.chain);
  const rules = rows.filter(x => x.rule).map(x => x.rule);
  check(tables.length === 1 && tables[0].family === 'inet' && tables[0].name === p.table
    && chains.length === 1 && chains[0].family === 'inet' && chains[0].table === p.table
    && chains[0].name === 'output' && chains[0].type === 'filter'
    && chains[0].hook === 'output' && chains[0].prio === -300 && chains[0].policy === 'drop'
    && rules.length === 5);
  const expected = expressions(ip, device);
  rules.forEach((rule, index) => {
    check(rule.family === 'inet' && rule.table === p.table && rule.chain === 'output');
    const expr = structuredClone(rule.expr);
    // nft versions may retain the redundant TCP protocol dependency.
    if (index === 2 && equal(expr[2], match({ meta: { key: 'l4proto' } }, 'tcp'))) expr.splice(2, 1);
    for (const e of expr) if (Object.hasOwn(e, 'counter')) {
      check(Object.keys(e).length === 1 && Number.isSafeInteger(e.counter.packets)
        && e.counter.packets >= 0 && Number.isSafeInteger(e.counter.bytes) && e.counter.bytes >= 0);
      e.counter = {};
    }
    check(equal(expr, expected[index]));
  });
  return rules.slice(2).map(r => r.expr.find(e => e.counter)?.counter.packets);
}
function runtimeFacts() {
  const status = fs.readFileSync('/proc/self/status', 'utf8');
  const field = key => new RegExp('^' + key + ':\\s*(.*)$', 'm').exec(status)?.[1];
  return { namespace: fs.readlinkSync('/proc/self/ns/net'), uid: process.getuid(),
    groups: process.getgroups(), noNewPrivs: field('NoNewPrivs'),
    capabilities: ['CapInh', 'CapPrm', 'CapEff', 'CapBnd', 'CapAmb'].map(field) };
}
function verifySnapshot(s, env, actual = runtimeFacts()) {
  const p = locations(env.SYNCHROFLOW_TEST_NETWORK_ID);
  check(s.id === env.SYNCHROFLOW_TEST_NETWORK_ID && env.OAUTH_ISOLATION_TABLE === p.table
    && env.PGHOST === '127.0.0.1' && env.PGPORT === '5432'
    && actual.uid > 0 && actual.uid === s.uid && actual.groups.length <= 1
    && actual.groups.every(g => g === s.gid) && actual.noNewPrivs === '1'
    && actual.capabilities.every(c => /^0+$/.test(c || ''))
    && /^net:\[\d+\]$/.test(s.namespace) && s.namespace === actual.namespace
    && s.namespace !== s.hostNamespace && s.namespace === s.anchorNamespace
    && s.forwarder.namespace === s.namespace && s.forwarder.alive === true
    && s.forwarder.host === '127.0.0.1' && s.forwarder.port === 5432);
  const endpoint = verifyService(s.container, s.network,
    env.SYNCHROFLOW_TEST_POSTGRES_CONTAINER_ID, env.PGMIGRATION_USER);
  check(s.forwarder.target === endpoint.IPAddress && s.forwarder.targetPort === 5432
    && s.anchor.NetworkSettings.Networks
    && Object.values(s.anchor.NetworkSettings.Networks).length === 1
    && Object.values(s.anchor.NetworkSettings.Networks)[0].NetworkID === endpoint.NetworkID
    && s.anchor.State.Running && s.anchor.Config.Labels?.['synchroflow.test-network'] === s.id);
  const counters = verifyPolicy(s.policy, s.id, endpoint.IPAddress, s.device);
  return { containerId: s.container.Id, host: env.PGHOST, port: 5432, counters };
}
function readFacts(socketPath, get = http.get) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const refused = () => new Error('TEST_NETWORK_ISOLATION_REJECTED');
    const failed = () => { if (!settled) { settled = true; reject(refused()); } };
    const req = get({ socketPath, path: '/facts' }, response => {
      let body = '';
      response.once('error', failed);
      response.once('aborted', failed);
      response.on('data', chunk => {
        body += chunk;
        if (body.length > 2000000) { failed(); req.destroy(refused()); }
      });
      response.once('end', () => {
        if (settled) return;
        try {
          check(response.statusCode === 200);
          const result = JSON.parse(body);
          settled = true; resolve(result);
        } catch { failed(); }
      });
      response.once('close', () => { if (!settled) failed(); });
    });
    req.once('error', failed);
    req.once('close', () => { if (!settled) failed(); });
    req.setTimeout(5000, () => { failed(); req.destroy(refused()); });
  });
}
async function requestFacts(id) {
  const p = locations(id);
  owned(p.dir, true); owned(p.helper);
  const socket = fs.lstatSync(p.socket);
  check(socket.isSocket() && socket.uid === 0);
  return readFacts(p.socket);
}
async function verifyIsolation(env = process.env) {
  return verifySnapshot(await requestFacts(env.SYNCHROFLOW_TEST_NETWORK_ID), env);
}
function snapshot(c, forwarder) {
  const p = locations(c.id);
  const container = docker(['inspect', c.service])[0];
  const network = docker(['network', 'inspect', c.network])[0];
  verifyService(container, network, c.service, c.administrator);
  const anchor = docker(['inspect', c.anchor])[0];
  check(anchor.Id === c.anchor && anchor.State.Running
    && anchor.Config.Labels?.['synchroflow.test-network'] === c.id);
  const namespace = namespaceAt('/run/netns/' + p.namespace);
  check(namespace === c.namespace && fs.readlinkSync('/proc/' + anchor.State.Pid + '/ns/net') === namespace);
  check(forwarder.exitCode === null && forwarder.signalCode === null);
  const forwardNamespace = fs.readlinkSync('/proc/' + forwarder.pid + '/ns/net');
  return { id: c.id, uid: c.uid, gid: c.gid, namespace, hostNamespace: c.hostNamespace,
    anchorNamespace: namespace, device: c.device, container, network, anchor,
    policy: JSON.parse(ns(c, '/usr/sbin/nft', ['-j', 'list', 'table', 'inet', p.table])),
    forwarder: { alive: true, namespace: forwardNamespace, host: '127.0.0.1', port: 5432,
      target: c.ip, targetPort: 5432 } };
}
function childEnv(c, input) {
  const env = {};
  // Preserve explicit workflow inputs, including unsafe DB URLs so the existing
  // harness can refuse them. Never pass loader, shell-init, agent or proxy knobs.
  for (const [key, value] of Object.entries(input)) if (
    /^(PG[A-Z_]*|NODE_ENV|DATABASE_URL|APP_DATABASE_URL|MIGRATION_DATABASE_URL|SHOPIFY_RECONNECT_DATABASE_URL|SYNCHROFLOW_[A-Z_]*|JWT_[A-Z_]*|ENCRYPTION_KEY|SHOPIFY_[A-Z_]*|RESEND_API_KEY|STRIPE_SECRET_KEY|DISABLE_QUEUE|CI|GITHUB_[A-Z_]*|RUNNER_TEMP|SKIP_DEPS|JEST_WORKERS|FORCE_COLOR)$/.test(key)) env[key] = value;
  return { ...env, PATH: c.testPath, HOME: '/tmp', SYNCHROFLOW_TEST_NETWORK_ID: c.id,
    SYNCHROFLOW_TEST_POSTGRES_CONTAINER_ID: c.service, OAUTH_ISOLATION_TABLE: locations(c.id).table,
    PGHOST: '127.0.0.1', PGPORT: '5432' };
}
function isolated(c, mode, input = {}, args = []) {
  const p = locations(c.id);
  // Every descriptor inherited by the namespace is a fresh pipe; no host socket
  // (including stdin/stdout/stderr sockets) crosses the namespace boundary.
  const proc = spawn('/usr/sbin/ip', ['netns', 'exec', p.namespace, '/usr/bin/setpriv',
    '--reuid=' + c.uid, '--regid=' + c.gid, '--clear-groups', '--bounding-set=-all',
    '--inh-caps=-all', '--ambient-caps=-all', '--no-new-privs', c.node, p.helper, mode, ...args],
  { cwd: c.repo, env: childEnv(c, input), stdio: ['pipe', 'pipe', 'pipe'], detached: true });
  proc.stdin.end();
  return proc;
}
async function finished(proc, echo = true) {
  let output = '';
  proc.stdout.on('data', b => { if (!echo) { output += b; check(output.length < 65536); } if (echo) process.stdout.write(b); });
  proc.stderr.on('data', b => { if (echo) process.stderr.write(b); });
  return new Promise((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', (code, signal) => resolve({ code: code ?? (signal === 'SIGINT' ? 130 : 143), output }));
  });
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function daemon(c) {
  const p = locations(c.id);
  const forwarder = isolated(c, 'forward', {}, [c.ip]);
  let ready = false;
  forwarder.stdout.on('data', b => { if (String(b).includes('FORWARD_READY')) ready = true; });
  for (let n = 0; n < 100 && !ready; n++) { check(forwarder.exitCode === null); await delay(50); }
  check(ready);
  const server = http.createServer((req, res) => {
    try {
      check(req.method === 'GET' && req.url === '/facts');
      res.end(JSON.stringify(snapshot(c, forwarder)));
    } catch { res.statusCode = 503; res.end('TEST_NETWORK_ISOLATION_REJECTED'); }
  });
  const connections = new Set();
  server.on('connection', socket => {
    connections.add(socket); socket.on('close', () => connections.delete(socket));
  });
  server.requestTimeout = 3000; server.headersTimeout = 3000;
  server.listen(p.socket, () => { fs.chmodSync(p.socket, 0o666); });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
    forwarder.kill('SIGTERM'); server.close(() => process.exit(0));
    for (const socket of connections) socket.destroy();
  });
}
function policyText(c) {
  const table = locations(c.id).table;
  return `add table inet ${table}\nadd chain inet ${table} output { type filter hook output priority -300; policy drop; }\n`
    + `add rule inet ${table} output oifname "lo" ip daddr 127.0.0.1 accept\n`
    + `add rule inet ${table} output oifname "lo" ip6 daddr ::1 accept\n`
    + `add rule inet ${table} output oifname "${c.device}" ip daddr ${c.ip} tcp dport 5432 counter accept\n`
    + `add rule inet ${table} output meta nfproto ipv4 counter drop\n`
    + `add rule inet ${table} output meta nfproto ipv6 counter drop\n`;
}
// The same lifecycle is fault-injected by DB-free contracts. The journal and
// deterministic name precede Docker allocation; cancellation never skips rollback.
async function setupLifecycle(c, ops) {
  let allocated = false;
  try {
    await ops.prepare(() => { allocated = true; });
    for (const stage of ['allocate', 'attach', 'filter', 'supervise', 'authenticate', 'probe', 'ready']) {
      check(!ops.cancelled());
      await ops[stage]();
      check(!ops.cancelled());
    }
  } catch {
    if (allocated) await ops.cleanup();
    fail();
  }
}
async function setup(c) {
  check(process.getuid() === 0 && c.uid > 0 && Number.isInteger(c.uid)
    && c.gid > 0 && Number.isInteger(c.gid) && path.isAbsolute(c.node) && path.isAbsolute(c.repo)
    && path.isAbsolute(c.temp) && typeof c.testPath === 'string');
  const p = locations(c.id);
  c.anchorName = 'sf_test_network_' + c.id;
  c.hostNamespace = fs.readlinkSync('/proc/self/ns/net');
  c.phase = 'allocating';
  let cancelled = false;
  const cancel = () => { cancelled = true; };
  process.on('SIGTERM', cancel); process.on('SIGINT', cancel);
  try {
    await setupLifecycle(c, {
      cancelled: () => cancelled,
      prepare(markOwned) {
        fs.mkdirSync(p.dir, { mode: 0o755 }); // refuse stale or foreign state
        markOwned();
        journal(c);
        publishHelper(p.helper);
      },
      allocate() {
        const container = docker(['inspect', c.service])[0];
        const attached = Object.values(container.NetworkSettings.Networks);
        check(attached.length === 1);
        c.network = attached[0].NetworkID;
        c.ip = verifyService(container, docker(['network', 'inspect', c.network])[0], c.service, c.administrator).IPAddress;
        journal(c);
        // Recover by this exact name+label if creation succeeds but its response
        // is lost before the returned ID can be journaled.
        c.anchor = run('/usr/bin/docker', ['create', '--name', c.anchorName, '--network', c.network,
          '--label', 'synchroflow.test-network=' + c.id, '--entrypoint', 'sleep', container.Config.Image, 'infinity']).trim();
        check(/^[0-9a-f]{64}$/.test(c.anchor));
        journal(c);
        run('/usr/bin/docker', ['start', c.anchor]);
      },
      attach() {
        const anchor = inspectAnchor(c);
        c.namespace = fs.readlinkSync('/proc/' + anchor.State.Pid + '/ns/net');
        check(c.namespace !== c.hostNamespace);
        journal(c); // record inode BEFORE publishing the namespace binding
        run('/usr/sbin/ip', ['netns', 'attach', p.namespace, String(anchor.State.Pid)]);
      },
      filter() {
        const route = JSON.parse(ns(c, '/usr/sbin/ip', ['-j', 'route', 'get', c.ip]))[0];
        check(route && /^[a-zA-Z0-9_.-]{1,15}$/.test(route.dev) && !route.gateway);
        c.device = route.dev;
        journal(c);
        ns(c, '/usr/sbin/nft', ['-f', '-'], policyText(c));
        ns(c, '/usr/sbin/ip', ['-6', 'route', 'add', '2001:db8::1/128', 'dev', 'lo']);
      },
      async supervise() {
        const log = fs.openSync(p.dir + '/supervisor.log', 'wx', 0o600);
        try {
          const supervisor = spawn(c.node, [p.helper, 'root-daemon', c.id],
            { env: cleanRootEnv(), stdio: ['ignore', log, log], detached: true });
          supervisor.on('error', () => { cancelled = true; });
          supervisor.unref();
          // Exact argv+UID discovery also recovers a spawn-to-journal interruption.
          c.supervisorPid = supervisor.pid;
          journal(c);
        } finally { fs.closeSync(log); }
        for (let n = 0; n < 100 && !fs.existsSync(p.socket) && !cancelled; n++) await delay(50);
        check(fs.existsSync(p.socket));
      },
      async authenticate() {
        const identity = await finished(isolated(c, 'identity', c.dbEnv), false);
        check(identity.code === 0 && /^CLUSTER=\d+\n$/.test(identity.output));
        c.cluster = identity.output.trim().slice(8);
        journal(c);
      },
      async probe() { check((await finished(isolated(c, 'probe', c.dbEnv))).code === 0); },
      ready() { c.phase = 'ready'; journal(c); console.log('TEST_NETWORK_NAMESPACE=VERIFIED'); },
      cleanup: () => lockedTeardown(c.id),
    });
  } finally { process.off('SIGTERM', cancel); process.off('SIGINT', cancel); }
}
async function forward(ip) {
  check(net.isIPv4(ip));
  const server = net.createServer(local => {
    const remote = net.connect({ host: ip, port: 5432 });
    local.on('error', () => remote.destroy()); remote.on('error', () => local.destroy());
    local.pipe(remote); remote.pipe(local);
    local.on('close', () => remote.destroy()); remote.on('close', () => local.destroy());
  });
  server.listen(5432, '127.0.0.1', () => console.log('FORWARD_READY'));
}
async function databaseMaintenance(cleanup) {
  const env = process.env;
  await verifyIsolation(env);
  const { Client } = require(require.resolve('pg', { paths: [process.cwd()] }));
  const client = new Client({ host: '127.0.0.1', port: 5432, database: 'postgres',
    user: env.PGMIGRATION_USER, password: env.PGMIGRATION_PASSWORD,
    connectionTimeoutMillis: 3000, query_timeout: 5000 });
  try {
    await client.connect();
    const r = (await client.query('SELECT current_user AS principal, system_identifier::text AS cluster FROM pg_catalog.pg_control_system()')).rows[0];
    check(r.principal === env.PGMIGRATION_USER && /^\d+$/.test(r.cluster));
    if (!cleanup) { console.log('CLUSTER=' + r.cluster); return; }
    check(r.cluster === env.SYNCHROFLOW_TEST_CLUSTER_ID && env.PGDATABASE === 'synchroflow_db');
    check((await client.query('SELECT 1 FROM pg_database WHERE datname=$1', [env.PGDATABASE])).rowCount === 1);
    const rows = (await client.query("SELECT datname FROM pg_database WHERE starts_with(datname, 'synchroflow_test_')")).rows;
    for (const { datname } of rows) {
      check(/^synchroflow_test_[A-Za-z0-9_]+$/.test(datname));
      await verifyIsolation(env);
      await client.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()', [datname]);
      await client.query('DROP DATABASE "' + datname + '"');
    }
    check((await client.query("SELECT 1 FROM pg_database WHERE starts_with(datname, 'synchroflow_test_')")).rowCount === 0);
    check((await client.query('SELECT 1 FROM pg_database WHERE datname=$1', [env.PGDATABASE])).rowCount === 1);
    console.log('TEST_NETWORK_DB_CLEANUP=PASS');
  } finally { await client.end(); }
}
async function probe() {
  for (const [family, address] of [[4, '192.0.2.1'], [6, '2001:db8::1'], [4, '127.0.0.11']]) {
    const before = await verifyIsolation();
    await new Promise((resolve, reject) => {
      const socket = require('node:dgram').createSocket('udp' + family);
      socket.send(Buffer.from('isolation-probe'), address === '127.0.0.11' ? 53 : 9, address, error => {
        socket.close();
        if (error && !['EPERM', 'EACCES'].includes(error.code)) reject(error); else resolve();
      });
    });
    const after = await verifyIsolation();
    const index = family === 4 ? 1 : 2;
    check(after.counters[index] > before.counters[index]);
  }
  for (const address of ['127.0.0.1', '::1']) await new Promise((resolve, reject) => {
    const server = net.createServer(socket => socket.end());
    server.on('error', reject);
    server.listen(0, address, () => {
      const client = net.connect(server.address().port, address);
      client.on('error', reject); client.on('close', () => server.close(resolve)); client.resume();
    });
  });
  console.log('OAUTH_EGRESS_IPV4=BLOCKED\nOAUTH_EGRESS_IPV6=BLOCKED\nOAUTH_DOCKER_DNS=BLOCKED\nOAUTH_LOOPBACK=PASS');
}
function inspectOptional(reference, inspect = docker) {
  try { return inspect(['inspect', reference])[0]; }
  catch (error) {
    if (error.status === 1 && /no such (object|container)/i.test(String(error.stderr))) return null;
    throw error;
  }
}
function inspectAnchor(c) {
  const name = 'sf_test_network_' + c.id;
  check(!c.anchorName || c.anchorName === name);
  const anchor = inspectOptional(c.anchor || name);
  if (!anchor) return null;
  check((!c.anchor || anchor.Id === c.anchor) && /^[0-9a-f]{64}$/.test(anchor.Id)
    && anchor.Name === '/' + name && anchor.Config.Labels?.['synchroflow.test-network'] === c.id);
  return anchor;
}
function processIdentity(pid) {
  try {
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(/\s+/);
    const result = { pid, start: fields[19], state: fields[0],
      uid: fs.statSync('/proc/' + pid).uid,
      argv: fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').split('\0').filter(Boolean) };
    if (result.state === 'Z' || result.state === 'X') return { ...result, namespace: null };
    return { ...result, namespace: fs.readlinkSync('/proc/' + pid + '/ns/net') };
  } catch (error) {
    if (['ENOENT', 'ESRCH'].includes(error.code)) return null;
    throw error;
  }
}
function sameProcess(a, b) {
  return !!a && !!b && a.pid === b.pid && a.start === b.start && a.uid === b.uid
    && a.namespace === b.namespace && equal(a.argv, b.argv);
}
function live(identity) { return identity && !['Z', 'X'].includes(identity.state); }
function processes() {
  return fs.readdirSync('/proc').filter(p => /^\d+$/.test(p)).map(p => processIdentity(Number(p))).filter(live);
}
function namespaceProcesses(c) {
  check(/^net:\[\d+\]$/.test(c.namespace || '') && c.namespace !== c.hostNamespace
    && fs.readlinkSync('/proc/self/ns/net') === c.hostNamespace);
  return processes().filter(proc => proc.namespace === c.namespace);
}
// Start time, exact argv, UID and namespace are rechecked before EVERY signal.
// A recycled PID is never signalled; zombies no longer hold executable workload.
async function stopProcess(identity, ops = { read: processIdentity, signal: process.kill, wait: delay }) {
  const present = () => { const current = ops.read(identity.pid); return live(current) && sameProcess(identity, current); };
  if (!present()) return;
  const signal = value => {
    if (present()) { try { ops.signal(identity.pid, value); } catch (error) { if (error.code !== 'ESRCH') throw error; } }
  };
  signal('SIGTERM');
  for (let n = 0; n < 40 && present(); n++) await ops.wait(50);
  signal('SIGKILL');
  for (let n = 0; n < 40 && present(); n++) await ops.wait(50);
  check(!present());
}
async function terminateNamespace(c, except = []) {
  const current = () => namespaceProcesses(c).filter(proc => !except.some(keep => sameProcess(keep, proc)));
  const signal = value => current().forEach(identity => {
    if (sameProcess(identity, processIdentity(identity.pid))) {
      try { process.kill(identity.pid, value); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  });
  signal('SIGTERM');
  for (let n = 0; n < 40 && current().length; n++) await delay(50);
  signal('SIGKILL');
  for (let n = 0; n < 40 && current().length; n++) await delay(50);
  check(current().length === 0);
}
function supervisors(c) {
  const argv = [c.node, locations(c.id).helper, 'root-daemon', c.id];
  return processes().filter(proc => proc.uid === 0 && proc.namespace === c.hostNamespace && equal(proc.argv, argv));
}
// Inspection/SQL errors are retained as failures, but cannot short-circuit either
// termination path. Resource deletion is conditional on both paths completing.
async function cleanupLifecycle(ops, cleanup) {
  const errors = [];
  let stopped = false, supervisorStopped = false;
  try {
    await ops.identify();
    await ops.stopWorkloads();
    if (cleanup) await ops.database();
  } catch { errors.push('INSPECTION_OR_DATABASE_CLEANUP'); }
  finally {
    try { await ops.terminateAll(); stopped = true; } catch { errors.push('WORKLOAD_TERMINATION'); }
    try { await ops.stopSupervisor(); supervisorStopped = true; } catch { errors.push('SUPERVISOR_TERMINATION'); }
    if (stopped && supervisorStopped) {
      try { await ops.remove(); } catch { errors.push('RESOURCE_REMOVAL'); }
    }
  }
  check(errors.length === 0);
}
async function teardown(c, cleanup = true) {
  const p = locations(c.id);
  check(c.hostNamespace === fs.readlinkSync('/proc/self/ns/net'));
  let anchor, preserve = [];
  await cleanupLifecycle({
    identify() {
      c.phase = 'stopping'; journal(c); // all subsequent root-run admissions refuse
      anchor = inspectAnchor(c);
      if (anchor?.State.Running) {
        const actual = fs.readlinkSync('/proc/' + anchor.State.Pid + '/ns/net');
        check(actual !== c.hostNamespace && (!c.namespace || c.namespace === actual));
        c.namespace = actual;
      }
      if (fs.existsSync('/run/netns/' + p.namespace)) {
        check(c.namespace && namespaceAt('/run/netns/' + p.namespace) === c.namespace);
      }
      if (!c.namespace) return;
      const forwardArgv = [c.node, p.helper, 'forward', c.ip];
      preserve = namespaceProcesses(c).filter(proc =>
        (proc.pid === anchor?.State.Pid) || (proc.uid === c.uid && equal(proc.argv, forwardArgv)));
    },
    async stopWorkloads() { if (c.namespace) await terminateNamespace(c, preserve); },
    async database() {
      if (!c.cluster) return; // setup never admitted any DB work
      const s = await requestFacts(c.id);
      verifyPolicy(s.policy, c.id, c.ip, c.device);
      check(s.namespace === c.namespace);
      const result = await finished(isolated(c, 'cleanup-db', { ...c.dbEnv, SYNCHROFLOW_TEST_CLUSTER_ID: c.cluster }));
      check(result.code === 0);
    },
    async terminateAll() {
      // Independent of broker, nft, Docker inspection and the named namespace
      // binding: kernel namespace membership in /proc is sufficient to stop work.
      if (c.namespace) await terminateNamespace(c);
    },
    async stopSupervisor() {
      for (const identity of supervisors(c)) await stopProcess(identity);
      check(supervisors(c).length === 0);
    },
    remove() {
      if (c.namespace) check(namespaceProcesses(c).length === 0);
      check(supervisors(c).length === 0);
      const remaining = inspectAnchor(c);
      if (remaining) run('/usr/bin/docker', ['rm', '-f', remaining.Id]);
      const binding = '/run/netns/' + p.namespace;
      if (fs.existsSync(binding)) {
        check(c.namespace && namespaceAt(binding) === c.namespace);
        run('/usr/sbin/ip', ['netns', 'delete', p.namespace]);
      }
      check(!inspectAnchor(c) && !fs.existsSync(binding));
      // Keep a root-owned, secret-free tombstone and flock inode until the job
      // ends, so repeated/concurrent cleanup cannot race state removal or reuse.
      c.phase = 'stopped'; delete c.dbEnv; journal(c);
      if (fs.existsSync(p.socket)) fs.unlinkSync(p.socket);
    },
  }, cleanup && c.phase !== 'stopped');
  console.log('TEST_NETWORK_CLEANUP=PASS');
}
async function lockedTeardown(id) {
  const p = locations(id);
  if (!fs.existsSync(p.dir)) return;
  owned(p.dir, true);
  const child = spawn('/usr/bin/flock', ['--wait', '15', p.dir + '/teardown.lock',
    process.execPath, __filename, 'root-teardown-locked', id],
  { env: cleanRootEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.end();
  process.exitCode = (await finished(child)).code;
}
async function readInput() {
  let text = '';
  for await (const chunk of process.stdin) { text += chunk; check(text.length < 200000); }
  return JSON.parse(text);
}
async function privileged(mode, payload, id, source = __filename) {
  const proc = spawn('/usr/bin/sudo', ['-n', '/usr/bin/env', '-i', 'PATH=' + SYSTEM_PATH,
    process.execPath, source, mode, ...(id ? [id] : [])], { stdio: ['pipe', 'pipe', 'pipe'] });
  proc.stdin.end(JSON.stringify(payload));
  const forwardSignal = signal => { try { proc.kill(signal); } catch { /* exited */ } };
  const term = () => forwardSignal('SIGTERM'), interrupt = () => forwardSignal('SIGINT');
  process.on('SIGTERM', term); process.on('SIGINT', interrupt);
  try { return (await finished(proc)).code; }
  finally { process.off('SIGTERM', term); process.off('SIGINT', interrupt); }
}
async function main(mode, argument) {
  if (mode === 'forward') return forward(argument);
  if (mode === 'identity' || mode === 'cleanup-db') return databaseMaintenance(mode === 'cleanup-db');
  if (mode === 'probe') return probe();
  if (mode === 'execute') {
    await verifyIsolation();
    const proc = spawn('/bin/bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', argument],
      { env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    proc.stdin.end(); process.exitCode = (await finished(proc)).code; return;
  }
  if (mode.startsWith('root-')) {
    check(process.getuid() === 0);
    if (mode === 'root-setup') return setup(await readInput());
    if (mode === 'root-teardown') return lockedTeardown(argument);
    if (mode === 'root-teardown-locked') {
      const p = locations(argument);
      owned(p.dir, true);
      const c = fs.existsSync(p.config) ? config(argument, false) : {
        id: argument, node: process.execPath, hostNamespace: fs.readlinkSync('/proc/self/ns/net'), phase: 'allocating',
      };
      // Initial setup can fail before the immutable helper copy is complete.
      // There are no admitted tests at that stage, but named allocations still
      // receive the same identity checks and termination/deletion guarantees.
      recoveryHelper(p.helper, __filename);
      process.on('SIGINT', () => {}); process.on('SIGTERM', () => {});
      return teardown(c, c.phase !== 'allocating');
    }
    const c = config(argument);
    if (mode === 'root-daemon') return daemon(c);
    if (mode === 'root-run') {
      check(c.phase === 'ready');
      const input = await readInput();
      const script = fs.realpathSync(input.script);
      check(fs.lstatSync(input.script).isFile() && fs.statSync(script).uid === c.uid
        && [c.repo, c.temp].some(dir => script.startsWith(dir + '/')));
      const child = isolated(c, 'execute', input.env, [script]);
      let cleanupTask;
      const cancel = () => { cleanupTask ||= lockedTeardown(c.id); };
      process.on('SIGTERM', cancel); process.on('SIGINT', cancel);
      const result = await finished(child);
      if (cleanupTask) await cleanupTask;
      process.off('SIGTERM', cancel); process.off('SIGINT', cancel);
      process.exitCode = cleanupTask ? 143 : result.code; return;
    }
    fail();
  }
  const env = process.env;
  const id = env.SYNCHROFLOW_TEST_NETWORK_ID || env.GITHUB_RUN_ID + '_' + env.GITHUB_RUN_ATTEMPT;
  const p = locations(id);
  if (mode === 'setup') {
    const dbEnv = {};
    for (const key of ['PGDATABASE', 'PGMIGRATION_USER', 'PGMIGRATION_PASSWORD']) dbEnv[key] = env[key];
    const c = { id, uid: process.getuid(), gid: process.getgid(), node: process.execPath,
      repo: fs.realpathSync(process.cwd()), temp: fs.realpathSync(env.RUNNER_TEMP),
      testPath: env.PATH, service: env.POSTGRES_SERVICE_ID, administrator: env.PGMIGRATION_USER, dbEnv };
    check(c.dbEnv.PGDATABASE === 'synchroflow_db' && c.administrator === 'sf_user');
    const code = await privileged('root-setup', c);
    if (code === 0) fs.appendFileSync(env.GITHUB_ENV,
      `SYNCHROFLOW_TEST_NETWORK_ID=${id}\nOAUTH_ISOLATION_TABLE=${p.table}\nSYNCHROFLOW_TEST_POSTGRES_CONTAINER_ID=${c.service}\n`);
    process.exitCode = code; return;
  }
  if (mode === 'teardown') {
    if (!fs.existsSync(p.dir)) return;
    owned(p.dir, true);
    const source = recoveryHelper(p.helper, __filename);
    process.exitCode = await privileged('root-teardown', {}, id, source); return;
  }
  owned(p.dir, true); owned(p.helper);
  if (mode === 'shell') {
    process.exitCode = await privileged('root-run', { script: argument, env }, id, p.helper); return;
  }
  fail();
}
module.exports = { locations, expressions, verifyService, verifyPolicy, verifySnapshot,
  verifyIsolation, runtimeFacts, childEnv, policyText, cleanupLifecycle, setupLifecycle,
  stopProcess, sameProcess, readFacts, publishHelper, recoveryHelper, inspectOptional };
if (require.main === module) main(process.argv[2] || '', process.argv[3]).catch(() => {
  console.error('TEST_NETWORK_ISOLATION_REJECTED'); process.exitCode = 1;
});
