import fs from 'node:fs';
import path from 'node:path';
const { expressions, verifySnapshot, verifyPolicy, childEnv } = require('../../scripts/ci/test-network-isolation');
const { cleanupLifecycle, setupLifecycle, stopProcess } = require('../../scripts/ci/test-network-isolation');

const ID = '900001_1';
const SERVICE = 'a'.repeat(64);
const NETWORK = 'b'.repeat(64);
function fixture() {
  const env = { SYNCHROFLOW_TEST_NETWORK_ID: ID, OAUTH_ISOLATION_TABLE: 'auth_oauth_' + ID,
    SYNCHROFLOW_TEST_POSTGRES_CONTAINER_ID: SERVICE, PGHOST: '127.0.0.1', PGPORT: '5432',
    PGMIGRATION_USER: 'sf_user' };
  const actual = { namespace: 'net:[1234]', uid: 1001, groups: [], noNewPrivs: '1',
    capabilities: Array(5).fill('0000000000000000') };
  const snapshot = { id: ID, uid: 1001, gid: 1001, namespace: 'net:[1234]',
    hostNamespace: 'net:[1233]', anchorNamespace: 'net:[1234]', device: 'eth0',
    container: { Id: SERVICE, State: { Running: true }, Config: { Image: 'postgres:16',
      Labels: { 'synchroflow.disposable-test': '1' }, Env: ['POSTGRES_USER=sf_user'] },
      HostConfig: { Tmpfs: { '/var/lib/postgresql/data': '' } }, Mounts: [{ Type: 'tmpfs' }],
      NetworkSettings: { Networks: { test: { IPAddress: '172.20.0.2', NetworkID: NETWORK } } } },
    network: { Id: NETWORK, Driver: 'bridge', Containers: { [SERVICE]: { IPv4Address: '172.20.0.2/16' } } },
    anchor: { State: { Running: true }, Config: { Labels: { 'synchroflow.test-network': ID } },
      NetworkSettings: { Networks: { test: { NetworkID: NETWORK } } } },
    forwarder: { alive: true, namespace: 'net:[1234]', host: '127.0.0.1', port: 5432,
      target: '172.20.0.2', targetPort: 5432 },
    policy: { nftables: [
      { table: { family: 'inet', name: 'auth_oauth_' + ID } },
      { chain: { family: 'inet', table: 'auth_oauth_' + ID, name: 'output', type: 'filter',
        hook: 'output', prio: -300, policy: 'drop' } },
      ...expressions('172.20.0.2', 'eth0').map((expr: any[]) => ({ rule: {
        family: 'inet', table: 'auth_oauth_' + ID, chain: 'output',
        expr: expr.map(e => e.counter ? { counter: { packets: 0, bytes: 0 } } : e),
      } })),
    ] },
  };
  return { env, actual, snapshot };
}

describe('test namespace independent admission', () => {
  it('accepts only live unprivileged namespace membership and exact disposable forwarding', () => {
    const f = fixture();
    expect(verifySnapshot(f.snapshot, f.env, f.actual)).toMatchObject({ containerId: SERVICE, port: 5432 });
  });
  const mutations: [string, (f: ReturnType<typeof fixture>) => void][] = [
    ['host namespace', f => { f.actual.namespace = f.snapshot.hostNamespace; }],
    ['other namespace', f => { f.actual.namespace = 'net:[9999]'; }],
    ['missing namespace marker', f => { f.env.SYNCHROFLOW_TEST_NETWORK_ID = ''; }],
    ['wrong table marker', f => { f.env.OAUTH_ISOLATION_TABLE = 'auth_oauth_9_9'; }],
    ['root test process', f => { f.actual.uid = 0; }],
    ['elevation enabled', f => { f.actual.noNewPrivs = '0'; }],
    ['effective capabilities', f => { f.actual.capabilities[2] = '0000000000000001'; }],
    ['bounding capabilities', f => { f.actual.capabilities[3] = '0000000000000001'; }],
    ['docker supplementary group', f => { f.actual.groups = [1001, 999]; }],
    ['wrong PostgreSQL ID', f => { f.snapshot.container.Id = 'c'.repeat(64); }],
    ['wrong PostgreSQL image', f => { f.snapshot.container.Config.Image = 'postgres:latest'; }],
    ['persistent PostgreSQL volume', f => { f.snapshot.container.Mounts[0].Type = 'volume'; }],
    ['missing disposable label', f => { f.snapshot.container.Config.Labels['synchroflow.disposable-test'] = '0'; }],
    ['wrong administrator', f => { f.env.PGMIGRATION_USER = 'sf_app'; }],
    ['wrong service network', f => { f.snapshot.network.Id = 'c'.repeat(64); }],
    ['wrong anchor network', f => { f.snapshot.anchor.NetworkSettings.Networks.test.NetworkID = 'c'.repeat(64); }],
    ['dead forwarder', f => { f.snapshot.forwarder.alive = false; }],
    ['host forwarder', f => { f.snapshot.forwarder.namespace = f.snapshot.hostNamespace; }],
    ['wrong forwarding destination', f => { f.snapshot.forwarder.target = '172.20.0.3'; }],
    ['wrong forwarding port', f => { f.snapshot.forwarder.targetPort = 443; }],
  ];
  it.each(mutations)('refuses %s', (_name, mutate) => {
    const f = fixture(); mutate(f);
    expect(() => verifySnapshot(f.snapshot, f.env, f.actual)).toThrow();
  });
  it.each([
    ['accept policy', (p: any) => { p.nftables[1].chain.policy = 'accept'; }],
    ['missing IPv6 rule', (p: any) => { p.nftables.pop(); }],
    ['extra established exception', (p: any) => { p.nftables.push(structuredClone(p.nftables[2])); }],
    ['wrong priority', (p: any) => { p.nftables[1].chain.prio = 0; }],
    ['broad loopback/Docker DNS', (p: any) => { p.nftables[2].rule.expr[1].match.right = { prefix: { addr: '127.0.0.0', len: 8 } }; }],
    ['wrong PostgreSQL port', (p: any) => { p.nftables[4].rule.expr[2].match.right = 443; }],
    ['drop replaced with accept', (p: any) => { p.nftables[5].rule.expr[2] = { accept: null }; }],
    ['extra NAT chain', (p: any) => { p.nftables.push({ chain: { name: 'redirect' } }); }],
  ])('refuses altered isolation: %s', (_name, mutate) => {
    const f = fixture(); mutate(f.snapshot.policy);
    expect(() => verifyPolicy(f.snapshot.policy, ID, '172.20.0.2', 'eth0')).toThrow();
  });
  it('removes loader, shell initialization, proxy and agent environment controls', () => {
    const env = childEnv({ id: ID, service: SERVICE, testPath: '/usr/bin' }, {
      NODE_OPTIONS: '--require=/tmp/host.js', NODE_PATH: '/tmp', BASH_ENV: '/tmp/init',
      LD_PRELOAD: '/tmp/x.so', HTTPS_PROXY: 'http://host', SSH_AUTH_SOCK: '/tmp/agent',
      DOCKER_HOST: 'tcp://host', PGUSER: 'sf_app', CI: 'true',
    });
    expect(env.PGUSER).toBe('sf_app');
    for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'BASH_ENV', 'LD_PRELOAD', 'HTTPS_PROXY', 'SSH_AUTH_SOCK', 'DOCKER_HOST']) {
      expect(env[key]).toBeUndefined();
    }
  });
});

describe('every CI database job retains isolated database coverage', () => {
  const workflow = require('js-yaml').load(fs.readFileSync(path.resolve(__dirname, '../../.github/workflows/ci-security.yml'), 'utf8'));
  const expectedGeneral = [
    'Provision reconnect executor/owner roles before migrations',
    'Revoke PUBLIC TEMPORARY on the CI service database', 'Apply migrations and release assertions',
    'Run live RLS and endpoint regressions', 'Run fresh-install release path',
    'Run STOCK-SUPPLY-01 targeted purchasing regressions', 'Run GH-1242 locked-action runtime regression',
    'Run OAuth callback regression with external egress blocked', 'Run GH-1046 credential lifecycle regressions',
    'Run GH-1068 reconnect executor regressions with real principals',
    'Run GH-1101 connection truth, manual recovery and GH-1262 S1 purchasing regressions',
    'Run S4-2 held-unit safety regressions', 'Run GH-1305 hierarchy and identity integration',
    'Run Floor Planning S2A geometry integration', 'Run Stow barcode projection contract',
    'Run Stow location capacity S1 and Problem Bin integration',
    'Run Release A LSU compatibility regressions',
    'Run Ship Operations S1 migration 0254 round-trip',
    'Run Ship Operations S1 parcel runtime',
    'Run SMB merchant stress regressions',
    'Run location and spatial integrity regressions',
    'Run Global Search integrity regressions',
    'Run warehouse execution integrity regressions',
    'Run Shopify privacy security contracts',
    'Run Shopify privacy erased-worker regression',
    'Run Shopify privacy lifecycle and erasure integration',
  ];
  // Milestone A: every group repeats the four database prerequisites, then runs its share.
  const { regressionGroups = {} } = require('../../scripts/ci/db-regression-targets.json');
  const prerequisites = expectedGeneral.slice(0, 4);
  const share = (group: string) => expectedGeneral.slice(4).filter((name) => regressionGroups[group]?.includes(name));
  const groups = ['rls-security', 'regression-receiving', 'regression-floor-execution', 'regression-fulfilment'];

  it('splits the database regressions across the groups without loss or duplication', () => {
    expect(Object.keys(regressionGroups)).toEqual(groups);
    expect(groups.flatMap(share).sort()).toEqual(expectedGeneral.slice(4).sort());
  });

  it.each([
    ...groups.map((group) => [group, [...prerequisites, ...share(group)]] as [string, string[]]),
    ['opening-inventory-cutover', [...expectedGeneral.slice(0, 3), 'Run S4-5 I4 cutover inclusion and opening inventory cutover regressions']],
  ])('%s wraps every database phase and keeps cleanup outside the namespace', (job, names) => {
    const steps = workflow.jobs[job as string].steps;
    const start = steps.findIndex((s: any) => s.name === 'Block external egress for database work');
    const end = steps.findIndex((s: any) => s.name === 'Restore runner network');
    expect(steps.slice(start + 1, end).map((s: any) => s.name)).toEqual(names);
    for (const step of steps.slice(start + 1, end)) {
      expect(step.shell).toBe('node scripts/ci/test-network-isolation.js shell {0}');
      expect(step.run).toBeTruthy();
    }
    expect(steps[start].shell).toBe('bash');
    expect(steps[end].shell).toBe('bash');
    expect(steps[end].if).toBe('always()');
    expect(steps[end].run).toBe('node scripts/ci/test-network-isolation.js teardown');
  });
});

// Fault-inject the actual privileged lifecycle orchestration, without sockets,
// subprocesses, Docker, SQL or a dependency on the development host's OS.
describe('cleanup survives broker failure and cancellation', () => {
  function operations(failure?: string) {
    const calls: string[] = [];
    const state = { workloads: true, supervisor: true, resources: true };
    const action = (name: string, effect = () => {}) => jest.fn(async () => {
      calls.push(name);
      if (failure === name) throw new Error('injected failure');
      effect();
    });
    return { calls, state, ops: {
      identify: action('identify'), stopWorkloads: action('stopWorkloads'),
      database: action('database'),
      terminateAll: action('terminateAll', () => { state.workloads = false; }),
      stopSupervisor: action('stopSupervisor', () => { state.supervisor = false; }),
      remove: action('remove', () => {
        expect(state.workloads).toBe(false); expect(state.supervisor).toBe(false);
        state.resources = false;
      }),
    } };
  }
  it.each(['identify', 'stopWorkloads', 'database'])(
    '%s failure is reported after workloads and supervisor are stopped', async failure => {
      const f = operations(failure);
      await expect(cleanupLifecycle(f.ops, true)).rejects.toThrow('TEST_NETWORK_ISOLATION_REJECTED');
      expect(f.calls.slice(-3)).toEqual(['terminateAll', 'stopSupervisor', 'remove']);
      expect(f.state).toEqual({ workloads: false, supervisor: false, resources: false });
      if (failure !== 'database') expect(f.ops.database).not.toHaveBeenCalled();
    });
  it('refuses destructive SQL when broker or policy verification fails', async () => {
    const f = operations();
    const sql = jest.fn();
    f.ops.database = jest.fn(async () => { throw new Error('broker unavailable / altered nft'); sql(); });
    await expect(cleanupLifecycle(f.ops, true)).rejects.toThrow();
    expect(sql).not.toHaveBeenCalled();
    expect(f.state.workloads).toBe(false); expect(f.state.supervisor).toBe(false);
  });
  it.each(['terminateAll', 'stopSupervisor'])('retains the namespace/policy if %s cannot be verified', async failure => {
    const f = operations(failure);
    await expect(cleanupLifecycle(f.ops, true)).rejects.toThrow();
    expect(f.ops.terminateAll).toHaveBeenCalled(); expect(f.ops.stopSupervisor).toHaveBeenCalled();
    expect(f.ops.remove).not.toHaveBeenCalled(); expect(f.state.resources).toBe(true);
  });
  it('repeated cleanup safely accepts already-removed owned resources', async () => {
    const f = operations();
    await cleanupLifecycle(f.ops, false);
    await cleanupLifecycle(f.ops, false);
    expect(f.state).toEqual({ workloads: false, supervisor: false, resources: false });
    expect(f.ops.database).not.toHaveBeenCalled();
    expect(f.ops.remove).toHaveBeenCalledTimes(2);
  });
  it('a resource-removal failure remains retryable after all processes are stopped', async () => {
    const f = operations('remove');
    await expect(cleanupLifecycle(f.ops, false)).rejects.toThrow();
    expect(f.state.workloads).toBe(false); expect(f.state.supervisor).toBe(false);
    f.ops.remove = jest.fn(async () => { f.state.resources = false; });
    await cleanupLifecycle(f.ops, false);
    expect(f.state.resources).toBe(false);
  });
});

describe('supervisor exit is awaited with PID-reuse protection', () => {
  const identity = { pid: 123, start: '456', state: 'S', uid: 0,
    namespace: 'net:[123]', argv: ['/usr/bin/node', '/run/helper.js', 'root-daemon', ID] };
  it('waits for TERM completion before returning', async () => {
    let current: any = { ...identity };
    const signal = jest.fn();
    const wait = jest.fn(async () => { current = null; });
    await stopProcess(identity, { read: () => current, signal, wait });
    expect(wait).toHaveBeenCalledTimes(1);
    expect(signal.mock.calls).toEqual([[123, 'SIGTERM']]);
  });
  it('kills and awaits a supervisor held open by a broker connection', async () => {
    let current: any = { ...identity };
    const signal = jest.fn((_pid: number, sig: string) => { if (sig === 'SIGKILL') current = null; });
    const wait = jest.fn(async () => {});
    await stopProcess(identity, { read: () => current, signal, wait });
    expect(wait).toHaveBeenCalledTimes(40);
    expect(signal.mock.calls).toEqual([[123, 'SIGTERM'], [123, 'SIGKILL']]);
  });
  it('never signals a reused PID after waiting', async () => {
    let current: any = { ...identity };
    const signal = jest.fn();
    const wait = jest.fn(async () => { current = { ...identity, start: '999' }; });
    await stopProcess(identity, { read: () => current, signal, wait });
    expect(signal.mock.calls).toEqual([[123, 'SIGTERM']]);
  });
  it.each(['uid', 'argv', 'namespace'])("refuses to signal another process with changed %s", async field => {
    const other: any = { ...identity, [field]: field === 'argv' ? [...identity.argv, 'extra'] : field === 'uid' ? 1000 : 'net:[999]' };
    const signal = jest.fn();
    await stopProcess(identity, { read: () => other, signal, wait: jest.fn() });
    expect(signal).not.toHaveBeenCalled();
  });
  it('does not report success when the same supervisor survives SIGKILL', async () => {
    await expect(stopProcess(identity, { read: () => identity, signal: jest.fn(), wait: async () => {} })).rejects.toThrow();
  });
  it('accepts a zombie as no longer executing workload', async () => {
    const signal = jest.fn();
    await stopProcess(identity, { read: () => ({ ...identity, state: 'Z' }), signal, wait: jest.fn() });
    expect(signal).not.toHaveBeenCalled();
  });
});

describe('partial setup journal and recovery', () => {
  const stages = ['prepare', 'allocate', 'attach', 'filter', 'supervise', 'authenticate', 'probe', 'ready'];
  function setupOps(failure?: string, cancellation?: string) {
    const calls: string[] = [];
    const resources = new Set<string>();
    let cancelled = false;
    const ops: any = { cancelled: () => cancelled, cleanup: jest.fn(async () => {
      calls.push('cleanup'); resources.clear();
    }) };
    for (const stage of stages) ops[stage] = jest.fn(async (markOwned?: () => void) => {
      calls.push(stage);
      if (stage === 'prepare') { markOwned!(); resources.add('journal'); }
      if (stage === 'allocate') {
        expect(resources.has('journal')).toBe(true);
        resources.add('named-and-labeled-anchor');
      }
      if (stage === 'attach') resources.add('namespace');
      if (stage === 'supervise') resources.add('supervisor');
      if (stage === cancellation) cancelled = true;
      if (stage === failure) throw new Error('interrupted after allocation');
    });
    return { ops, resources, calls };
  }
  it.each(stages)('recovers all allocations after interruption at %s', async stage => {
    const f = setupOps(stage);
    await expect(setupLifecycle({}, f.ops)).rejects.toThrow();
    expect(f.ops.cleanup).toHaveBeenCalledTimes(1);
    expect(f.calls.at(-1)).toBe('cleanup'); expect(f.resources.size).toBe(0);
  });
  it.each(['allocate', 'attach', 'supervise', 'probe'])('cancellation after %s rolls back before admission', async stage => {
    const f = setupOps(undefined, stage);
    await expect(setupLifecycle({}, f.ops)).rejects.toThrow();
    expect(f.ops.cleanup).toHaveBeenCalledTimes(1); expect(f.resources.size).toBe(0);
    expect(f.ops.ready).not.toHaveBeenCalled();
  });
  it('does not clean up a foreign/stale directory when exclusive creation fails', async () => {
    const f = setupOps();
    f.ops.prepare = jest.fn(async () => { throw new Error('EEXIST'); });
    await expect(setupLifecycle({}, f.ops)).rejects.toThrow();
    expect(f.ops.cleanup).not.toHaveBeenCalled();
  });
  it('reports cleanup failure instead of claiming rollback success', async () => {
    const f = setupOps('attach');
    f.ops.cleanup = jest.fn(async () => { throw new Error('resource deletion failed'); });
    await expect(setupLifecycle({}, f.ops)).rejects.toThrow('resource deletion failed');
  });
});

describe('broken broker streams reject through lifecycle cleanup', () => {
  const { EventEmitter } = require('node:events');
  const { readFacts } = require('../../scripts/ci/test-network-isolation');
  function broker() {
    let respond: any, timeout: any;
    const req = new EventEmitter();
    req.setTimeout = (_ms: number, fn: any) => { timeout = fn; };
    req.destroy = jest.fn((error: any) => req.emit('error', error));
    const get = (_options: any, callback: any) => { respond = callback; return req; };
    const response = new EventEmitter(); response.statusCode = 200;
    const promise = readFacts('/unused-test-socket', get);
    respond(response);
    return { req, response, promise, timeout: () => timeout() };
  }
  it.each(['error', 'aborted', 'close'])('a mid-response %s reaches workload and supervisor termination', async event => {
    const f = broker();
    const stopped: string[] = [];
    const cleanup = cleanupLifecycle({
      identify: async () => {}, stopWorkloads: async () => {}, database: () => f.promise,
      terminateAll: async () => { stopped.push('workloads'); },
      stopSupervisor: async () => { stopped.push('supervisor'); },
      remove: async () => { stopped.push('resources'); },
    }, true);
    f.response.emit('data', '{"incomplete":');
    expect(() => f.response.emit(event, new Error('ECONNRESET'))).not.toThrow();
    await expect(cleanup).rejects.toThrow('TEST_NETWORK_ISOLATION_REJECTED');
    expect(stopped).toEqual(['workloads', 'supervisor', 'resources']);
  });
  it.each(['timeout', 'oversize'])('%s rejects and destroys the request with an explicit error', async reason => {
    const f = broker();
    if (reason === 'timeout') f.timeout(); else f.response.emit('data', 'x'.repeat(2000001));
    await expect(f.promise).rejects.toThrow('TEST_NETWORK_ISOLATION_REJECTED');
    expect(f.req.destroy).toHaveBeenCalledWith(expect.any(Error));
  });
  it('accepts a complete response even when normal close events follow end', async () => {
    const f = broker();
    f.response.emit('data', '{"ok":true}'); f.response.emit('end');
    f.response.emit('close'); f.req.emit('close');
    await expect(f.promise).resolves.toEqual({ ok: true });
  });
});

describe('recovery helper publication is atomic', () => {
  const { publishHelper } = require('../../scripts/ci/test-network-isolation');
  function io(failure?: string) {
    const files = new Map<string, string>();
    const calls: string[] = [];
    const step = (name: string) => { calls.push(name); if (failure === name) throw new Error('injected I/O failure'); };
    return { files, calls, ops: {
      copyFileSync: (_source: string, temporary: string) => { files.set(temporary, 'partial'); step('copy'); files.set(temporary, 'complete'); },
      chmodSync: () => step('chmod'), openSync: () => { step('open'); return 7; },
      fsyncSync: () => step('fsync'), closeSync: () => step('close'),
      renameSync: (temporary: string, destination: string) => { step('rename'); files.set(destination, files.get(temporary)!); files.delete(temporary); },
    } };
  }
  it.each(['copy', 'chmod', 'open', 'fsync'])('an interrupted %s never publishes a truncated recovery helper', failure => {
    const f = io(failure);
    expect(() => publishHelper('/unused/helper.js', f.ops)).toThrow();
    expect(f.files.has('/unused/helper.js')).toBe(false);
    expect(f.calls).not.toContain('rename');
  });
  it('publishes the complete helper only after fsync and close', () => {
    const f = io(); publishHelper('/unused/helper.js', f.ops);
    expect(f.files.get('/unused/helper.js')).toBe('complete');
    expect(f.calls).toEqual(['copy', 'chmod', 'open', 'fsync', 'close', 'rename']);
  });
});

it('retries a stopped setup tombstone even if helper publication never completed', () => {
  const { recoveryHelper } = require('../../scripts/ci/test-network-isolation');
  const immutable = '/run/job/helper.js', bootstrap = '/repo/scripts/ci/test-network-isolation.js';
  const validate = jest.fn();
  expect(recoveryHelper(immutable, bootstrap, () => false, validate)).toBe(bootstrap);
  expect(recoveryHelper(immutable, bootstrap, () => false, validate)).toBe(bootstrap);
  expect(validate).not.toHaveBeenCalled();
  expect(recoveryHelper(immutable, bootstrap, () => true, validate)).toBe(immutable);
  expect(validate).toHaveBeenCalledWith(immutable);
  expect(() => recoveryHelper(immutable, bootstrap, () => true, () => { throw new Error('foreign helper'); })).toThrow();
});

describe('Docker absence classification', () => {
  const { inspectOptional } = require('../../scripts/ci/test-network-isolation');

  it.each([
    'Error: No such object: anchor',
    'error: no such object: anchor',
    'Error: No such container: anchor',
    'error: no such container: anchor',
  ])('accepts confirmed absence: %s', stderr => {
    const inspect = jest.fn(() => {
      throw Object.assign(new Error('Docker error'), { status: 1, stderr });
    });
    expect(inspectOptional('anchor', inspect)).toBeNull();
    expect(inspect).toHaveBeenCalledWith(['inspect', 'anchor']);
  });

  it.each([
    [1, 'permission denied'],
    [1, 'Cannot connect to the Docker daemon'],
    [2, 'error: no such object: anchor'],
  ])('rejects unrelated failures: %s %s', (status, stderr) => {
    const error = Object.assign(new Error('Docker error'), { status, stderr });
    expect(() => inspectOptional('anchor', () => { throw error; })).toThrow(error);
  });

  it('returns an existing container unchanged', () => {
    const anchor = { Id: 'anchor' };
    expect(inspectOptional('anchor', () => [anchor])).toBe(anchor);
  });
});
