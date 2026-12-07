# LightNAS console and UEFI branding

The console displays the LightNAS artwork while waiting for VNC. It removes the overlay upon connection so firmware, installers, prompts, and the running guest remain fully visible. TianoCore artwork in a connected console is drawn by the virtual machine firmware; CSS cannot replace it.

The firmware workflow builds a separate x86-64 OVMF code and variable-store pair from a pinned upstream EDK II source revision, substituting the existing LightNAS artwork at build time. Before publishing the artifact it launches QEMU and checks that the actual guest framebuffer contains the expected logo. No distribution firmware files or existing VM definitions are overwritten.

## Automatic firmware installation

After the main-branch build and boot check succeeds, the workflow publishes a separate versioned firmware release. On x86-64 systems with libvirt installed, the normal installer downloads the asset, checks the SHA-256 digest supplied by the trusted GitHub release API, validates its file list and internal checksums, and installs the versioned pair. Existing firmware and VMs are never overwritten. Set `LIGHTNAS_INSTALL_BRANDED_UEFI=0` to skip. A missing release or network failure leaves standard firmware intact and is reported during installation.

## Manual fallback (after successful CI)

Download the `lightnas-ovmf-x64-202608` artifact from the successful firmware workflow for a reviewed LightNAS commit, extract it to a directory on the NAS and run as root:

```sh
bash /opt/lightnas/scripts/firmware/install-ovmf.sh /path/to/extracted-artifact
```

The build is installed to an immutable version-specific location. When installed, the new VM wizard exposes **UEFI · LightNAS logo (no Secure Boot)**. This is an explicit non-Secure-Boot profile, for compatible new non-Windows guests only. Normal UEFI remains the default for Windows installation and standard BIOS/UEFI are unchanged. Existing VMs are not modified: switching their firmware without validating the NVRAM layout, keys, OS boot entries and recovery path is unsafe. A Secure Boot branded variant and migration of existing guests require later qualification. No branded firmware is offered on other CPU architectures.

The checksum manifest verifies accidental damage, not provenance: use only the artifact from the trusted repository workflow. Future firmware security updates must be built and tested separately and installed to a new version-specific directory.
