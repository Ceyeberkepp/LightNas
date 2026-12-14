#!/usr/bin/env python3
"""Native CPU/OS preflight; deliberately runs before installing Node.js."""
import argparse
import json
import os
import platform
import stat
import sys
import subprocess
from pathlib import Path

ALIASES = {'x86_64':'amd64','x64':'amd64','aarch64':'arm64','armv7l':'armhf','armv6l':'armel','ia32':'i386','i386':'i386','i486':'i386','i586':'i386','i686':'i386','riscv64':'riscv64'}

def inspect(machine=None, cpuinfo=None, architecture=None, ram_bytes=None):
    machine = machine or platform.machine().lower()
    if architecture is None:
        try:
            architecture = subprocess.check_output(['dpkg','--print-architecture'], text=True, timeout=5).strip()
        except (OSError, subprocess.SubprocessError):
            architecture = ALIASES.get(machine,machine)
    architecture = ALIASES.get(architecture,architecture)
    if cpuinfo is None:
        try: cpuinfo = Path('/proc/cpuinfo').read_text()
        except OSError: cpuinfo = ''
    flags = None
    for line in cpuinfo.splitlines():
        if line.split(':',1)[0].strip().lower() in ('flags','features') and ':' in line:
            current = set(line.split(':',1)[1].lower().split())
            flags = current if flags is None else flags.intersection(current)
    if ram_bytes is None:
        ram_bytes = os.sysconf('SC_PAGE_SIZE') * os.sysconf('SC_PHYS_PAGES')
    return {'architecture':architecture,'machine':machine,'bits':32 if architecture in ('i386','armhf','armel') else 64,
            'ramMiB':ram_bytes//(1024**2),'cpuCount':os.cpu_count() or 1,'cpuFlags':sorted(flags or set()),
            'applicationProfile':'full',
            'qualified':architecture=='amd64',
            'fullRuntimeRequired':'Node.js >=22; must pass a native execution probe',
            'kubernetesLocal':architecture in ('amd64','arm64','armhf'),
            'kubernetesReason':None if architecture in ('amd64','arm64','armhf') else 'No release-qualified bundled K3s runtime for this architecture.'}

def detect_execution_environment(run=subprocess.run):
    # Container takes precedence: its parent may itself be a VM.
    for option, kind in (('--container', 'container'), ('--vm', 'vm')):
        try:
            result = run(['systemd-detect-virt', option, '--quiet'],
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=3)
        except (OSError, subprocess.SubprocessError):
            return 'unknown'
        if result.returncode == 0:
            return kind
        if result.returncode != 1:
            return 'unknown'
    return 'no-virtualization-detected'


def native_vm_preflight(run=subprocess.run, stat_path=os.stat):
    environment = detect_execution_environment(run)
    try:
        device = 'detected' if stat.S_ISCHR(stat_path('/dev/kvm').st_mode) else 'not-a-device'
    except FileNotFoundError:
        device = 'missing'
    except OSError:
        device = 'unverified'
    return {'environment': environment, 'kvmDevice': device, 'vmBootVerified': False}


def native_vm_preflight_message(report):
    if report['kvmDevice'] == 'detected':
        return '/dev/kvm detected; this does not verify service access or guest boot.'
    if report['kvmDevice'] == 'unverified':
        return 'Could not inspect /dev/kvm yet; native VM readiness is not verified.'
    prefix = '/dev/kvm is not available at preflight. '
    if report['environment'] == 'vm':
        return prefix + 'For nested VMs, choose a hypervisor or cloud instance that exposes KVM to this Linux guest.'
    if report['environment'] == 'container':
        return prefix + 'For native VMs, the container host must expose KVM to this guest.'
    return prefix + 'For native VMs, verify CPU virtualization and Linux KVM support.'


if __name__ == '__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--architecture')
    parser.add_argument('--report-native-vm', action='store_true')
    args=parser.parse_args()
    report=inspect(architecture=args.architecture)
    if args.report_native_vm:
        vm_report = native_vm_preflight()
        report['nativeVmPreflight'] = vm_report
        print('      VM preflight: ' + native_vm_preflight_message(vm_report), file=sys.stderr)
    print(json.dumps(report,sort_keys=True))
