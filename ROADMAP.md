# Genesis development roadmap

Reliability work on the current acceptance branch comes first. Bootstrap changes stay off that branch until the two-VM networking stall is fixed, the isolated pair test passes 10 consecutive times, and full acceptance passes three consecutive times on the same commit.

## Decentralized self-updating bootstrap

Each device must support:

- Offline startup from the last authorized local package.
- Automatic peer discovery.
- Signed version discovery.
- Peer-to-peer software distribution.
- Version enforcement.
- Backward compatibility with the previous authorized version.
- Safe rollback.
- Seamless provider upgrades without rebooting a running guest VM.

After reliability work, publish two test URLs with different bootstrap and Genesis versions for desktop and iPhone testing. The older device must discover and install the newer authorized version through the peer network while the guest keeps running.
