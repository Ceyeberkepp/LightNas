# LightNAS

<img src="public/assets/lightnas-logo.png" alt="LightNAS" width="480">

**[Official LightNAS website](https://lightnas.live/)**

## Try the LightNAS live demo

**[Open LightNAS Demo](https://demoln.cyveraxnova.com/)** — explore the actual LightNAS interface with simulated system data in a safe, read-only environment. No installation required.

LightNAS is an independent lightweight NAS and infrastructure operating environment with storage, files/media, networking, native system containers, virtual machines, applications, and administration in one interface. It is designed to run on bare metal or a standard Linux virtual machine without requiring any particular external hypervisor platform.

## One installation, one repository

LightNAS has two separate appliance installs maintained from this repository. They share backend/runtime code and updates, but an installed appliance has one dedicated interface rather than a NAS/Hypervisor runtime switch.

**NAS edition:**

```bash
curl -fsSL https://raw.githubusercontent.com/Ceyeberkepp/LightNas/main/install.sh | bash
```

Use the NAS installer for the storage/files/media appliance. Use the Hypervisor installer for the dedicated virtualization host interface. Both remain in this repository.

## LightNAS support and knowledge base

For the NAS edition:

- **[LightNAS Support Guide](docs/LIGHTNAS-SUPPORT-GUIDE.md)** — how the NAS edition works, services, storage, apps, LXC, VMs, noVNC, networking, updates, performance and support triage.
- **[LightNAS Knowledge Base](docs/kb/lightnas/README.md)** — installation/update, slow UI, noVNC, Windows VM performance, storage visibility, App Store, container networking, service startup, backups, file performance and support-data collection.

See [product positioning, pricing, and hardware compatibility](docs/PRODUCT-POSITIONING.md) for our product direction, current qualification and comparison approach.

## Platform design targets

LightNAS is being designed around a **2 GB RAM / 35 GB system-storage minimum**
and a broad hardware-compatibility goal spanning legacy through current
hardware. Target architecture families include x86/x86_64, ARM, and RISC-V.
Current support is not yet complete across every architecture or legacy CPU, so
the project tracks verified support separately from compatibility targets.

The project also requires architecture-aware ready-to-use OCI/Docker
applications and major Linux system-container images, faster cached installs,
and a substantially faster large-ISO workflow with streaming, progress, and
resumable uploads.

See **[docs/PLATFORM-REQUIREMENTS.md](docs/PLATFORM-REQUIREMENTS.md)** for the
hardware, architecture, image-catalog, resource-budget, upload-performance, and
installation-performance requirements.

Build enforcement and the current verified-vs-target support matrix are documented in
**[docs/BUILD-VALIDATION.md](docs/BUILD-VALIDATION.md)**. CI runs the platform
contract on every pull request so low-resource, upload, and native-architecture
assumptions cannot silently regress.

## What works now

- Safe first-run appliance setup
- Appliance Settings page for changing the device name, display time zone, and administrator password (requires the current password; password changes sign out every session)
- Scrypt password hashing and secure, HTTP-only login sessions
- Responsive login, dashboard, sidebar, and mobile navigation
- Live Linux CPU, memory, kernel, uptime, disk, mount, and accessible ZFS pool/dataset inventory
- Storage Pools page listing actual accessible ZFS pools; create and rename persistent file-backed storage spaces within LightNAS Files
- Local user management with administrator-only control endpoints and regular users who can manage files
- Dedicated Admin Center with account controls including disable, enable, password reset and session revocation
- Grouped navigation with Admin Center anchored at the bottom, and system, light, or dark appearance preferences
- Editable local Networking and Firewall controls backed by the privileged LightNAS host daemon, including Ethernet/Wi-Fi connection selection, DHCP/static IPv4, DNS/gateway, bridges, VLANs and UFW rules
- Available capacity and mount location of the actual LightNAS file directory, even when an LXC exposes no physical disk
- Media and image folders for documents, photos, videos, and ISO uploads; multiple file uploads stream up to 1 GB each
- FFmpeg-backed media conversion to MP4, WebM, MP3, JPEG, PNG and WebP (when the input contains a compatible stream)
- SMTP relay settings with TLS or STARTTLS, optional authentication, certificate validation and a test-send action
- Creation of ZFS datasets in existing pools and compression/quota edits on hosts that delegate ZFS permissions
- Native System Containers page backed by LXC/liblxc and native Virtual Machines page backed by QEMU/KVM + libvirt
- Native LXC system-container creation/lifecycle/terminal, native KVM VM creation/lifecycle/edit/noVNC, and an optional separate Docker/OCI App Store engine
- Authenticated file browser backed by the appliance data directory: create folders, streamed upload/download, and delete files or empty folders
- Hardware eligibility estimates for core NAS, containers, VMs, local AI, and directory services
- Persistent planned-share records for SMB, NFS, and SFTP workflows (create/remove plans; configuration only)
- Recent activity timeline
- Atomic local configuration writes
- API validation, request-size limits, security headers, and protected endpoints
- Automated tests for setup, authentication, inventory, and share creation

The storage screen displays the real available capacity of the appliance file directory, even if no physical disks are visible. If the data directory resides on the OS filesystem, the UI says so explicitly. For separate local storage, attach or mount an existing filesystem at `/var/lib/lightnas` before installation and verify its capacity in Storage. The storage source may be local hardware, a virtual disk, or storage presented by the operator's chosen virtualization platform. The installer does not partition or format a disk. The storage screen also reads host mount information, block-device metadata, and, if installed and accessible, `zpool list` and `zfs list`. Inside LXC it may show no physical disks or pools. Storage spaces are directories under `/var/lib/lightnas/files/Spaces` on the LXC's existing filesystem, not independently redundant pools. LightNAS does **not** create physical ZFS pools, modify Samba/NFS exports, or partition disks. On a host with existing ZFS pools and delegated permissions, enable `LIGHTNAS_ZFS_ENABLED=1` in `/etc/lightnas/runtime.env` to allow dataset creation and property changes. Saved share plans do not create real shares. Uploads are limited to 1 GB per file and available disk space. ISO uploads under Files/ISO are not automatically made available to libvirt hosts. Media conversion uses the installed FFmpeg codecs and is limited to five minutes per job; video encoding can consume significant CPU and may fail for unsupported inputs. Document indexing is not implemented. SMTP credentials are stored in the owner-only appliance state file and must be protected with host backups and a TLS reverse proxy. Local users can manage files but cannot access admin APIs; these are LightNAS accounts, not Linux, LDAP, or SMB accounts. The interface is plain HTTP on the LAN: use a TLS reverse proxy and trusted network before handling sensitive files or passwords.

## Container and VM runtimes

LightNAS treats virtualization as a **built-in OS function**. Native system-container and VM management run locally on the LightNAS host.

- **System containers:** native LXC/liblxc. LightNAS creates full Linux system containers with their own userspace, init/services, filesystem and network namespace while sharing the LightNAS kernel. Docker is not the Containers backend.
- **Virtual machines:** native QEMU/KVM managed through libvirt. LightNAS creates qcow2-backed guests, attaches ISO media, uses VirtIO devices, controls lifecycle through libvirt and exposes the guest console through embedded noVNC.
- **Privileged operations:** a root-owned `lightnas-host-agent.service` exposes a narrow Unix-socket API to the unprivileged Node control plane. It owns LXC lifecycle and host network/firewall mutations; it does not expose arbitrary shell execution.
- **Networking:** NetworkManager is the editable host network layer for wired Ethernet, Wi-Fi, connection profiles, DHCP/static IPv4, DNS/gateway, bridges and VLANs. UFW/nftables provide the firewall layer. Wi-Fi can be the appliance uplink; guests should normally use a routed/NAT virtual network when a station-mode Wi-Fi device cannot participate in a transparent Ethernet bridge.
- **Apps:** Docker/OCI is a separate App Store engine and is enabled by default by the one-click installer. It can be disabled with `LIGHTNAS_ENABLE_DOCKER_APPS=0`. The Containers page never uses Docker; System Containers remain native LXC/liblxc.

On bare metal or a normal VM, `install.sh` installs the native LXC and KVM/libvirt stack automatically. Hardware virtualization requires `/dev/kvm`; if it is missing, LightNAS reports VMs as unavailable instead of silently delegating creation to another host.

When LightNAS itself is installed inside a container or nested virtualized environment, nested LXC/KVM depends on capabilities granted by the outer platform. LightNAS remains the local runtime manager after installation. Platform-specific helpers exist only to prepare the outer environment when required and are not part of normal LightNAS compute operations.

This mirrors the underlying open-source architecture used by virtualization appliances: LXC-style kernel isolation for system containers and QEMU/KVM for full virtual machines. Incus is another open-source implementation of the same distinction, using LXC for system containers and QEMU for VMs.


## Bootable installer build (experimental)

`iso/build.sh` prepares a Debian 13 amd64 ISO hybrid live image with the Debian interactive installer and the LightNAS control plane included. The Debian installer asks the operator to select and partition the OS target disk. It does not preselect a disk, and the installer must be tested in a VM before writing it to USB or using it on a NAS. On a separate Debian or Ubuntu build machine with network access and sufficient disk space:

```bash
sudo apt-get install live-build debootstrap xorriso squashfs-tools
sudo bash iso/build.sh
```

The build writes `dist/LightNAS-amd64.iso` and a SHA-256 file. A successful GitHub Actions build produces a bootable-format ISO and uploads it under **Artifacts** on the [ISO build run](https://github.com/Ceyeberkepp/LightNas/actions/workflows/build-iso.yml); the artifact is a ZIP containing the ISO and checksum. The image has not yet been boot-tested in a VM or installed on disk. Treat it as experimental, test with an expendable virtual disk first, and do not install it over existing NAS data. The current running LXC is only for testing the control plane.

## App interoperability

The built-in App Store uses reviewed Docker/OCI recipes for services such as Nginx, Jellyfin, Uptime Kuma, Heimdall, OpenSpeedTest, and Ansible Semaphore. Installing an app from LightNAS downloads it, creates its persistent storage, publishes its web service on the LightNAS LAN address, authorizes the reviewed firewall port, starts it after reboot, checks that the service is reachable, and displays an **Open application** button. App installation uses the integrated LightNAS application engine and does not require external hypervisor commands or manual `socat` port forwarding. The engine is optional and intentionally separated from **System Containers**. Native LXC containers are for full Linux environments; OCI app containers are the application deployment mechanism. Persistent app settings under `/var/lib/lightnas/apps` remain separate from LXC root filesystems.

## Run locally

Requirements: Linux or macOS and Node.js 22 or newer.

```bash
npm start
```

Open `http://127.0.0.1:3080`.

To make the preview reachable from another computer on the LAN:

```bash
NAS_HOST=0.0.0.0 npm start
```

Do not expose this development milestone directly to the public internet.

## One-command Debian/Ubuntu installation

For the complete installation procedure, bare-metal and VM deployment,
container networking, imported-template behavior, optional platform-specific
integration helpers, validation commands, upgrades, and troubleshooting, see
**[docs/INSTALLATION.md](docs/INSTALLATION.md)**.

Run as `root` on the NAS host or test LXC:

```bash
curl -fsSL https://raw.githubusercontent.com/Ceyeberkepp/LightNas/main/install.sh | bash
```

The installer adds Node.js 22 when required, checks out LightNAS under
`/opt/lightnas`, keeps appliance state under `/var/lib/lightnas`, and installs
an automatically starting `lightnas.service`. New installations use
`https://<LIGHTNAS-IP>:3080` with a unique local certificate. Browsers will
warn until this certificate is explicitly trusted. For existing HTTP installs,
use `sudo bash /opt/lightnas/scripts/enable-local-https.sh` after updating the
checkout; the utility migrates the same port and attempts rollback on failure.
See [the installation guide](docs/INSTALLATION.md) for certificate trust and
reverse-proxy/tunnel migration precautions.

The installer prepares native LXC/liblxc plus QEMU/libvirt. It uses native KVM virtualization when the CPU, kernel and host permissions support it; it never silently falls back to QEMU TCG CPU emulation. LightNAS still runs its full NAS control plane and native containers where supported without KVM, while native VM creation reports a clear hardware requirement. Docker is never the System Containers backend; it is used only by the App Store and can be disabled with `LIGHTNAS_ENABLE_DOCKER_APPS=0`.

### Optional external-platform integrations

LightNAS does not require a specific hypervisor for normal operation. Install
it directly on supported Linux hardware or inside a standard Linux VM using the
normal installer above.

Platform-specific deployment or migration helpers are documented separately so
the main LightNAS installation path remains platform-neutral. See
**[docs/INTEGRATIONS.md](docs/INTEGRATIONS.md)**.

Imported LXC templates are unpacked with nested-LXC-safe handling: archived
`/dev/*` device nodes are skipped because LXC supplies the runtime `/dev`.
The main installer also installs the required `tar`, `gzip`, `xz-utils`,
and `zstd` tools automatically.

To update the web service, rerun the normal `install.sh` command. Check
`/var/lib/lightnas/runtime-status.txt` for local runtime capability results.

To update an existing Git-based installation, run `install.sh` again. It performs a fast-forward-only source update and preserves state under `/var/lib/lightnas`.

## Test

```bash
npm test
```

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `NAS_HOST` | `127.0.0.1` | HTTP listen address |
| `NAS_PORT` | `3080` | HTTP listen port |
| `NAS_DATA_FILE` | `data/state.json` | Persistent control-plane state |
| `NAS_DEV` | unset | Disables static caching when set |

State is written atomically with owner-only file permissions. Production deployment will add TLS termination, encrypted secret storage, persistent sessions, CSRF tokens, rate limiting, and a root-owned privileged agent with a narrow authenticated command interface.

## Architecture

```text
Browser / PWA
    │
    ├── Responsive management UI
    │
HTTP API + job control plane (unprivileged)
    │
    ├── Authentication, RBAC, groups, 2FA and API/webhook layer
    ├── Hardware/capability discovery
    ├── Persistent configuration
    └── Typed operations / audit boundary
          │
          └── LightNAS privileged host daemon (local Unix socket)
                ├── Storage and filesystem operations
                ├── Native LXC/liblxc system containers
                │     └── interactive browser terminal
                ├── Native QEMU/KVM + libvirt virtual machines
                │     └── embedded noVNC
                ├── NetworkManager
                │     ├── Ethernet / Wi-Fi
                │     ├── DHCP / static addressing
                │     ├── bridges / VLANs
                │     └── DNS / gateways
                ├── UFW / nftables firewall
                └── Identity / backup adapters

Optional application engine
    └── Docker / OCI (App Store only; never the System Containers backend)

Optional external integrations
    └── Third-party hypervisors or platforms for deployment, migration,
        interoperability, or import/export only
        (not required for normal LightNAS operation)
```


## Storage agent and operation framework

The supported storage-control workflow now implements:

1. Enumerate physical disks through `/sys`, `lsblk`, SMART, and udev.
2. Model disks, pools, filesystems, shares, and health independently.
3. Generate an exact impact preview for every storage mutation.
4. Run approved operations through a narrow root-owned service.
5. Add progress events, cancellation boundaries, logs, and rollback metadata.
6. Configure Samba/NFS shares with idempotent adapters and validation.

See `Lightweight_AI_NAS_OS_Design_Brief.md` for the complete product vision and phased roadmap.


## License and responsibility

**LightNAS is currently pre-production software for development and early testing only.**

The current source is **not open source**. It is available to the community at no charge under the **LightNAS Development and Community Evaluation License** for personal lab, development, evaluation, education, and early testing use.

Current restrictions include:

- no production use;
- no enterprise or organizational operational use without a separate paid license;
- no commercial or hosted-service use without a separate paid license;
- no public redistribution or repackaging except as allowed by the license;
- no reverse engineering, decompilation, disassembly, or reconstruction of non-public LightNAS components without the copyright holder's prior express written permission, except where law requires otherwise (per Section 8 of the license);
- community access is free for permitted non-enterprise development/testing use.

Enterprise, commercial, production, OEM, hosting, managed-service, and similar organizational uses require a separate paid LightNAS license.

The project may release designated portions under an open-source license after development and testing reach an appropriate stage. No current or future open-source release is promised by the present license, and any later open-source release will identify the exact files/version and license that apply.

See [LICENSE](LICENSE) for the complete terms.

LightNAS is an independent product. Third-party names are used only where
needed to describe optional compatibility, deployment, migration, or
integration behavior and do not imply affiliation or endorsement.

Operators remain responsible for the virtual machines, containers,
applications, services, storage, networks, credentials, data, backups,
third-party licenses, costs, security, and compliance of resources they create,
import, connect, or manage with LightNAS on their own infrastructure.

See [DISCLAIMER.md](DISCLAIMER.md) for the complete platform and workload
responsibility notice.

## Approved storage operation workflow

The existing Storage screen now links to an administrator-only workflow for disk/health inventory, exact mutation previews, approved share or filesystem jobs, live progress and configuration recovery. The updated installer adds a separate root-owned storage agent while retaining the current application and host agent. See [storage operation framework](docs/storage-operation-framework.md) for deployment, supported operations and remaining migration work.
