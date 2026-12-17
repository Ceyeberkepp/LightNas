#!/usr/bin/env python3
"""Validate native default and keyboard entries in an extracted LightNAS ISO."""
import re
import shlex
import sys
from pathlib import Path

NORMAL, KEYBOARD = 'lightnas-native-live', 'lightnas-native-keyboard'
KEYBOARD_FLAG = 'lightnas.installer_ui=keyboard'


def need(condition, message):
    if not condition:
        raise ValueError(message)


def line_tokens(block, command):
    matches = re.findall(rf'(?im)^\s*{command}\s+([^\n]+)$', block)
    need(len(matches) == 1, f'Expected one {command} command per native installer entry')
    return shlex.split(matches[0])


def native_grub(text):
    entries = re.findall(r'(?sm)^\s*menuentry\b([^\n{]*)\{(.*?)^\s*\}', text)
    need(entries and re.search(r'(?m)^\s*set default=0\s*$', text), 'Graphical GRUB default missing')
    need(re.search(r'(?m)^\s*set timeout_style=menu\s*$', text), 'GRUB menu is not explicitly visible')
    need(f'--id={NORMAL}' in entries[0][0], 'Graphical entry is not first in GRUB')
    result = {}
    for ident in (NORMAL, KEYBOARD):
        blocks = [(title, body) for title, body in entries if f'--id={ident}' in title.split()]
        need(len(blocks) == 1, f'Expected one GRUB entry named {ident}')
        title, block = blocks[0]
        if ident == KEYBOARD:
            need('Keyboard Mode' in title, 'Keyboard entry is not labeled')
        linux = line_tokens(block, 'linux')
        initrd, = line_tokens(block, 'initrd')
        result[ident] = linux[0], initrd, linux[1:]
    return result


def native_bios(text):
    need(line_tokens(text, 'default') == [NORMAL], 'Graphical BIOS default missing')
    parts = re.split(r'(?im)^\s*label\s+(\S+)\s*$', text)
    result = {}
    for ident in (NORMAL, KEYBOARD):
        indexes = [i for i in range(1, len(parts), 2) if parts[i] == ident]
        need(len(indexes) == 1, f'Expected one BIOS entry named {ident}')
        body = parts[indexes[0] + 1]
        if ident == KEYBOARD:
            need(re.search(r'(?im)^\s*menu label .*Keyboard Mode', body), 'Keyboard entry is not labeled')
        kernel, = line_tokens(body, 'kernel')
        args = line_tokens(body, 'append')
        initrd = [arg.removeprefix('initrd=') for arg in args if arg.startswith('initrd=')]
        need(len(initrd) == 1, 'BIOS initrd missing')
        result[ident] = kernel, initrd[0], args
    return result



def packaged_live_path(root, image):
    need(image.startswith('/live/') and '..' not in Path(image).parts,
         f'Expected a packaged live image: {image}')
    root = root.resolve(strict=True)
    path = (root / image.lstrip('/')).resolve()
    need(path.is_relative_to(root) and path.is_file(), f'Boot image missing from ISO: {image}')
    return path


def keyboard_boot_inputs(root):
    menu = native_grub((root / 'boot/grub/grub.cfg').read_text())
    normal, keyboard = menu[NORMAL], menu[KEYBOARD]
    need(normal[:2] == keyboard[:2], 'Graphical and keyboard boot artifacts differ')
    kernel, initrd, args = keyboard
    need('boot=live' in args and 'lightnas.installer=1' in args
         and args.count(KEYBOARD_FLAG) == 1 and 'nomodeset' in args,
         'Packaged keyboard entry does not invoke the native keyboard installer')
    return packaged_live_path(root, kernel), packaged_live_path(root, initrd), args


def verify(root):
    root = root.resolve(strict=True)
    grub = root / 'boot/grub/grub.cfg'
    need(grub.is_file(), 'UEFI GRUB menu missing in packaged ISO')
    bios = [root / p for p in ('isolinux/isolinux.cfg', 'syslinux/syslinux.cfg') if (root / p).is_file()]
    need(bios, 'BIOS menu missing in packaged ISO')
    result = [native_grub(grub.read_text())]
    result += [native_bios(path.read_text()) for path in bios]
    for menu in result:
        normal, keyboard = menu[NORMAL], menu[KEYBOARD]
        need(normal[:2] == keyboard[:2], 'Graphical and keyboard boot artifacts differ')
        for image in normal[:2]:
            packaged_live_path(root, image)
        for args in (normal[2], keyboard[2]):
            need('boot=live' in args and 'lightnas.installer=1' in args, 'Native installer flags missing')
        need(not any(arg.startswith('lightnas.installer_ui=') for arg in normal[2]),
             'Default entry changes installer mode')
        need(keyboard[2].count(KEYBOARD_FLAG) == 1 and 'nomodeset' in keyboard[2],
             'Keyboard entry does not explicitly bypass graphics')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('usage: verify-iso-keyboard-menu.py EXTRACTED_ISO')
    verify(Path(sys.argv[1]))
    print('Packaged BIOS and UEFI menus both default to graphical and offer Keyboard Mode.')
