// Hot-add and enrollment import these channel peers. A missing export must fail
// before a guest boot, not after the standalone heartbeat is already running.
import assert from 'node:assert/strict';
import {createChannelMemoryPeer, createChannelStoragePeer} from './shard-link.mjs';

assert.equal(typeof createChannelMemoryPeer, 'function');
assert.equal(typeof createChannelStoragePeer, 'function');
console.log('GENESIS_SHARD_LINK_EXPORTS_PASSED');
