# Why LightNAS: product positioning and hardware compatibility

Updated 2026-12-08. This page describes product goals and approved commercial pricing, not a claim that every planned feature has shipped or that every target processor is qualified.

## One infrastructure environment, more hardware choices

LightNAS brings file and storage services, virtual machines, system containers, applications, networking and administration into a unified management environment. Its goal is to reduce separate infrastructure consoles and extend the useful life of compatible hardware, from legacy systems to modern servers.

The core appliance targets 2 GiB RAM and 35 GiB system storage. Workloads, virtualization, Kubernetes, distributed storage and other services may require substantially more memory, CPU features, disk space or network resources. Native execution is the goal; support is not based on silently substituting CPU emulation or a reduced feature profile.

## Architecture and hardware qualification

See [the platform support manifest](../config/platform-support.json) for the current machine-readable source of truth.

| Architecture | Current qualification | Target |
|---|---|---|
| x86-64 (AMD64/Intel 64) | Release-qualified complete control-plane build | Full native platform |
| x86 32-bit (i386) | Target; not release-qualified | Full native platform |
| ARM64 | Target; not release-qualified | Full native platform |
| ARM32 (armhf, armel) | Target; not release-qualified | Full native platform |
| RISC-V 64-bit | Target; not release-qualified | Full native platform |

CPU generations dating to approximately 2000 are a compatibility goal, not a guarantee of operation on every processor. Firmware, kernel, instruction-set requirements, memory, storage, native runtime and virtualization extensions must be checked on each platform. A CPU able to operate a storage appliance is not necessarily able to run hardware-accelerated virtual machines. No unsupported configuration should be advertised as production-ready without native install, boot, operation and recovery evidence.

## Where LightNAS aims to differentiate

- NAS-first infrastructure administration, while also supporting workload management.
- A broad native architecture and legacy hardware compatibility program.
- A lightweight core footprint, with optional services sized separately.
- Unified migration, storage, backup and disaster recovery workflows.
- Planned native LDS distributed storage and enterprise automation, which remain subject to qualification.
- A single enterprise subscription with included premium product support.

Proxmox VE is a mature virtualization-focused platform with integrated KVM, LXC, storage, networking and clustering; it also offers Arm64 support. TrueNAS is a mature OpenZFS-oriented storage platform with integrated application and VM/container capabilities, depending on edition and hardware. These products should not be described as lacking capabilities simply because LightNAS targets them too. Evaluate the actual applicable release, hardware and workflow.

LightNAS does not claim absolute superiority, benchmark parity, universal hardware compatibility, regulatory certification or production readiness solely from roadmap features. A comparison should cite measured workloads and reproducible tests, including memory use, storage integrity and throughput, VM performance, recovery times and native platform qualification.

Vendor references (reviewed 2026-12-08):
- [Proxmox VE features](https://www.proxmox.com/en/products/proxmox-virtual-environment/features)
- [Proxmox Arm64 support](https://proxmox.com/en/about/company-details/press-releases/proxmox-virtual-environment-launches-official-arm64-support)
- [TrueNAS Community features](https://www.truenas.com/truenas-community-edition-features/)
- [TrueNAS Enterprise](https://www.truenas.com/truenas-enterprise/)

## Commercial pricing direction

Community: free, with optional paid product support. Enterprise: USD $2,000 per occupied physical CPU socket annually, including Premium Support. Eligible introductory first-year offer: USD $1,500 per socket; standard annual renewal is USD $2,000 per socket. Cores and hardware threads are not sockets. No commercial lifetime license. Community paid support does not grant Enterprise features.

The pricing and support model is approved for implementation; checkout, subscriptions, service scope, support availability and renewal operations must be validated before commercial launch. Existing repository license terms continue to apply until formally revised by the owner.
