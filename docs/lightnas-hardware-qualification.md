# Qualify LightNAS on real hardware

From a LightNAS source checkout on the Linux machine being evaluated:

```sh
python3 scripts/hardware-qualification.py
```

This prints a local report. It does not install anything, format disks,
create a VM, mount a filesystem, contact the licensing service or send
telemetry. Run as the account whose device access you want to measure.
A missing Node executable means the runtime has not been tested; an
illegal instruction is distinct from a missing executable.

For each real machine, record the exact model and CPU separately, along
with the tested revision and whether it booted natively. Keep these
checks distinct:

1. **App parity:** Start the native LightNAS runtime, test sign-in, file
   read/write to scratch storage, administration, and test-license
   activation/revocation. Use the same workflows you test on amd64.
2. **Storage and LDS:** Exercise the intended storage and mount features
   using disposable data. A visible or accessible FUSE device does not
   prove mount policy allows LightNAS to create a mount.
3. **VM and container workloads:** Verify an actual guest boot when
   supported. The KVM API probe does not start a guest or establish any
   performance claim. If KVM is inaccessible, record it as an explicit
   hardware or environment limit; do not substitute emulation for a pass.
4. **2 GB operation:** On a 2 GB machine, measure a cold start and sustained
   file-serving memory, not just installed RAM. Test guest headroom separately.

An emulated CI check is regression evidence, not certification of every
physical CPU of an architecture or year. Publish only the tested hardware
and verified capabilities.


## Bare-metal installer acceptance

Use a spare, empty target drive in a lab machine and disconnect other drives
with data. Record the installer build or SHA-256, firmware boot mode as shown
by the machine (UEFI or legacy), drive type, and display resolution. Before
confirming any erase, check that the selected drive is the intended spare and
that the graphical installer remains usable where it previously stalled.
Then install, remove the USB, boot from the installed disk, and verify the
LightNAS HTTPS page and sign-in. A photo of a stalled screen should omit any
passwords or other private information.

Record the USB boot, installed-disk reboot, and HTTPS/sign-in separately. A
passing virtual-machine run or local capability report does not replace any
of these physical checks. Test a RAID preview without confirming erase if
disposable additional drives are not available; do not claim RAID installation
from a preview.
