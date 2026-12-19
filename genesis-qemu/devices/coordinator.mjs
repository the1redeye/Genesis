// LAN enrollment point for CPU, RAM and storage provider agents.
// A provider is physical only when it connects from another machine.
// Start an agent on that machine with:
//   GENESIS_PROVIDER_TOKEN=... node genesis-qemu/devices/agent.mjs --role ram --bind 0.0.0.0
import {randomBytes} from 'node:crypto';
import {createEnrollment, serveEnrollment} from './enroll.mjs';

const host = process.env.GENESIS_ENROLL_HOST || '0.0.0.0';
const port = Number(process.env.GENESIS_ENROLL_PORT || 47800);
const token = process.env.GENESIS_ENROLL_TOKEN || randomBytes(24).toString('hex');
const enrollment = createEnrollment({staleMs: 8000});
const directory = await serveEnrollment(enrollment, port, host, token);
console.log('GENESIS_ENROLLMENT_READY', JSON.stringify({
  host: directory.host,
  port: directory.port,
  token,
  physicalNetworkPeers: false
}));
