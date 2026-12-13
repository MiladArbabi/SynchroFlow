#!/usr/bin/env node
'use strict';

// Select every running application Machine from `flyctl machine list --json`.
// Unknown shapes fail closed so post-deploy verification cannot silently omit
// an instance. A missing process group is included conservatively.
function selectRunningAppMachines(payload) {
  const machines = Array.isArray(payload) ? payload : payload?.machines;
  if (!Array.isArray(machines) || machines.length === 0) throw new Error('Fly machine inventory is empty or malformed');
  const ids = new Set();
  for (const machine of machines) {
    const group = machine?.config?.metadata?.fly_process_group
      ?? machine?.process_group ?? machine?.processGroup ?? machine?.PROCESS;
    if (group === 'worker' || group === 'scheduler') continue;
    const state = String(machine?.state ?? machine?.State ?? '').toLowerCase();
    if (['stopped', 'destroyed', 'destroying'].includes(state)) continue;
    if (!['started', 'running'].includes(state)) throw new Error(`application Machine has unresolved state: ${state || 'missing'}`);
    const id = machine?.id ?? machine?.ID;
    if (typeof id !== 'string' || !/^[0-9a-f]{12,32}$/.test(id)) throw new Error('running application Machine has invalid ID');
    if (ids.has(id)) throw new Error(`duplicate application Machine ID: ${id}`);
    ids.add(id);
  }
  if (ids.size === 0) throw new Error('no running application Machines found');
  return [...ids].sort();
}

// GH-1076: stopped Machines cannot be inspected over SSH, but they restart on
// their configured image. Every non-destroyed Machine must share exactly one
// image so the revision proven on the running ones covers all of them.
function uniformImage(payload) {
  const machines = Array.isArray(payload) ? payload : payload?.machines;
  if (!Array.isArray(machines) || machines.length === 0) throw new Error('Fly machine inventory is empty or malformed');
  const images = new Set();
  for (const machine of machines) {
    const state = String(machine?.state ?? machine?.State ?? '').toLowerCase();
    if (['destroyed', 'destroying'].includes(state)) continue;
    const image = machine?.config?.image;
    if (typeof image !== 'string' || !image) throw new Error(`Machine ${machine?.id ?? '?'} has no configured image`);
    images.add(image);
  }
  if (images.size !== 1) throw new Error(`Machines do not share one image: ${[...images].sort().join(', ') || 'none'}`);
  return [...images][0];
}

async function main(argv = process.argv.slice(2)) {
  try {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    if (argv.includes('--uniform-image')) { console.log(uniformImage(JSON.parse(input))); return; }
    for (const id of selectRunningAppMachines(JSON.parse(input))) console.log(id);
  } catch (error) {
    console.error(`FLY_MACHINE_SELECTION=REFUSED reason=${error.message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();
module.exports = { selectRunningAppMachines, uniformImage, main };
