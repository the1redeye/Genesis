# OpenStackClient access to the Genesis lab

The [local instance service](../genesis-qemu/cloud/README.md) exposes a
small subset of Compute v2.1 for the official OpenStack CLI. The CLI and
dashboard use one shared VM slot. An instance started from either can
be inspected and discarded from the other. There is no Nova scheduler,
Keystone identity service, external network, persistent volume or tenant
isolation. The service starts the same fault-injection Linux fixture as
the dashboard and discards its contents on deletion.

## Try the local service

Prepare the QEMU build and start the service using the linked instructions.
Use an isolated Bash shell with no other OpenStack cloud configured. Install
python-openstackclient 7.4.0 in a virtual environment. Paste the private
management link into the hidden prompt. Keep the link and token private.

```bash
read -rs -p 'Private Genesis link: ' link
echo
export OS_AUTH_TYPE=token_endpoint OS_COMPUTE_API_VERSION=2.1
export OS_URL="${link%/#*}/v2.1" OS_TOKEN="${link##*#}"
unset link
openstack server create --flavor 1 --image f5119bb5-c879-4b16-a3b5-fd8c6234d608 genesis-lab
openstack server list
```

Copy the returned server UUID. Run `openstack server show UUID` using that
value. BUILD lasts several minutes while the Linux guest verifies storage
and swap. ACTIVE requires fresh guest heartbeats. Stop and discard only
the lab VM you intend to remove with `openstack server delete UUID`.
Close the shell or unset OS_TOKEN, OS_URL, OS_AUTH_TYPE and OS_COMPUTE_API_VERSION.

The only supported profile is 1 vCPU and 256 MiB of RAM with the supplied
Linux image and 192 MiB volatile swap. The adapter rejects extra disks,
custom networks, user data and multiple instances. It expects a local
token, not credentials for another cloud. The contract test uses a simulated
manager. The separate QEMU workflow uses the actual browser VM and verifies
heartbeat progress with all dashboard viewers disconnected.
