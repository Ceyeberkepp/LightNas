#!/usr/bin/env python3
"""Boot a checksum-pinned ISO through its default GUI, not a serial shell.

QEMU has a read-only ISO and newly created QCOW2 targets only.
Only visually recognized pages can advance. No writes are retried on failure.
"""
import csv
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import re
import runpy
import socket
import ssl
import subprocess
import sys
import tempfile
import time


def words(text):
    return re.findall(r'[a-z0-9]+', text.lower())


def parse_ocr(tsv):
    lines = {}
    for row in csv.DictReader(io.StringIO(tsv), delimiter='\t'):
        if row['level'] != '5' or not row['text'].strip():
            continue
        key = tuple(row[name] for name in ('page_num', 'block_num', 'par_num', 'line_num'))
        x, y, w, h = (int(row[name]) for name in ('left', 'top', 'width', 'height'))
        lines.setdefault(key, []).append((row['text'], x, y, x + w, y + h))
    return list(lines.values())


def locate(lines, phrase):
    target = ''.join(words(phrase))
    if not target:
        return None
    for line in lines:
        for start in range(len(line)):
            text = ''
            for end in range(start, len(line)):
                text += ''.join(words(line[end][0]))
                if text == target:
                    boxes = line[start:end + 1]
                    return min(b[1] for b in boxes), min(b[2] for b in boxes), max(b[3] for b in boxes), max(b[4] for b in boxes)
                if not target.startswith(text):
                    break
    return None


def boot_row_in_raid_preview(lines):
    # The native installer displays decimal GB. Only the 40 GiB QCOW2
    # boot fixture is 42.9 GB; the data disks are 8 and 12 GiB. Linux
    # enumeration order can be different with multiple PCI block devices.
    words_on_screen = [entry for line in lines for entry in line]
    hits = []
    for word, x, y, x2, y2 in words_on_screen:
        match = re.fullmatch(r'devi?(vd[a-z]+)', ''.join(words(word)))
        if not match:
            continue
        # Tesseract's sparse-text mode often puts columns of the same
        # drive row into separate OCR blocks. Require geometrically
        # aligned size, unit and Disk columns in the same row.
        neighbors = sorted(
            (entry for entry in words_on_screen if entry[1] >= x2 and min(y2, entry[4]) > max(y, entry[2])),
            key=lambda entry: entry[1],
        )
        if [words(entry[0]) for entry in neighbors[:3]] == [['42', '9'], ['gb'], ['disk']]:
            hits.append((match.group(1), (x, y, x2, y2)))
    return hits[0] if len(hits) == 1 else None


def verified_summary(lines, device, raid_preview):
    def right_of_label(label, value):
        left, right = locate(lines, label), locate(lines, value)
        return bool(left and right and left[2] < right[0]
                    and min(left[3], right[3]) > max(left[1], right[1]))

    return (bool(locate(lines, 'Installation Summary'))
            and right_of_label('Target disk', f'/dev/{device}')
            and (not raid_preview
                 or right_of_label('Data RAID plan', 'RAID 1 Mirror 2 data drive(s)')))


class Display:
    def __init__(self, vm, endpoint, evidence):
        self.vm, self.evidence = vm, evidence
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(8)
        for _ in range(100):
            if vm.poll() is not None:
                raise RuntimeError('QEMU exited before the graphical console started')
            try:
                self.sock.connect(str(endpoint))
                break
            except (FileNotFoundError, ConnectionRefusedError):
                time.sleep(0.1)
        else:
            raise RuntimeError('QEMU display socket unavailable')
        self.stream = self.sock.makefile('rwb')
        assert 'QMP' in json.loads(self.stream.readline())
        self.command('qmp_capabilities')

    def command(self, name, **arguments):
        self.stream.write(json.dumps({'execute': name, 'arguments': arguments}).encode() + b'\n')
        self.stream.flush()
        while True:
            line = self.stream.readline()
            if not line:
                raise RuntimeError('QEMU disconnected')
            message = json.loads(line)
            if 'error' in message:
                raise RuntimeError(str(message['error']))
            if 'return' in message:
                return message['return']

    def key(self, *keys):
        self.command('send-key', keys=[{'type': 'qcode', 'data': k} for k in keys], **{'hold-time': 75})
        time.sleep(0.12)

    def click(self, x, y):
        assert 0 <= x < self.width and 0 <= y < self.height, (x, y, self.width, self.height)
        abs_move = [{'type': 'abs', 'data': {'axis': axis, 'value': round(32767 * position / (length - 1))}}
                    for axis, position, length in (('x', x, self.width), ('y', y, self.height))]
        self.command('input-send-event', events=abs_move + [{'type': 'btn', 'data': {'button': 'left', 'down': True}}])
        self.command('input-send-event', events=[{'type': 'btn', 'data': {'button': 'left', 'down': False}}])
        time.sleep(0.2)

    def observe(self, ocr_timeout, scale=1, centered_dialog=False):
        if self.vm.poll() is not None:
            raise RuntimeError(f'QEMU exited ({self.vm.returncode})')
        ppm = self.evidence / 'last-screen.ppm'
        self.command('screendump', filename=str(ppm))
        with ppm.open('rb') as image:
            assert image.readline().strip() == b'P6'
            self.width, self.height = map(int, image.readline().split())
        source = ppm
        left = top = 0
        if scale > 1 or centered_dialog:
            from PIL import Image
            suffix = 'dialog-ocr' if centered_dialog else 'ocr'
            source = self.evidence / f'last-screen-{suffix}.png'
            with Image.open(ppm) as image:
                if centered_dialog:
                    left, top = int(self.width * .38), int(self.height * .41)
                    image = image.crop((left, top, int(self.width * .62), int(self.height * .59)))
                image.resize((image.width * scale, image.height * scale), Image.Resampling.BICUBIC).save(source)
        # Keep the most recent screenshot even if OCR runs out of time. Do
        # not leave a TSV from a different frame next to it.
        tsv_path = self.evidence / 'last-screen.tsv'
        tsv_path.unlink(missing_ok=True)
        try:
            result = subprocess.run(
                ['tesseract', str(source), 'stdout', '--psm', '11', 'tsv'],
                check=True, capture_output=True, text=True, timeout=ocr_timeout,
                env={**os.environ, 'OMP_THREAD_LIMIT': '1', 'OMP_NUM_THREADS': '1'},
            )
        except subprocess.TimeoutExpired:
            with (self.evidence / 'ocr-diagnostics.log').open('a') as log:
                log.write(f'Frame OCR exceeded {ocr_timeout:.2f}s; no GUI action taken.\n')
            return []
        tsv_path.write_text(result.stdout)
        return [[(word, left + x // scale, top + y // scale, left + x2 // scale, top + y2 // scale)
                 for word, x, y, x2, y2 in line] for line in parse_ocr(result.stdout)]

    def wait(self, label, *phrases, limit=40, scale=1):
        until = time.monotonic() + limit
        while time.monotonic() < until:
            lines = self.observe(min(12, max(0.1, until - time.monotonic())), scale)
            for phrase in phrases:
                if box := locate(lines, phrase):
                    print(f'Seen: {label}', flush=True)
                    return box
            time.sleep(1.5)
        raise RuntimeError(f'Did not see {label}; inspect last-screen, OCR diagnostics and QEMU logs')

    def wait_raid_boot_row(self, limit=40):
        until = time.monotonic() + limit
        while time.monotonic() < until:
            lines = self.observe(min(12, max(0.1, until - time.monotonic())), scale=2)
            if found := boot_row_in_raid_preview(lines):
                device, (x, y, x2, y2) = found
                print(f'Seen: 40 GiB disposable boot image at /dev/{device}', flush=True)
                self.click((x + x2) // 2, (y + y2) // 2)
                return device
            time.sleep(1.5)
        raise RuntimeError('Could not identify one disposable 40 GiB boot row; no disk selected')

    def wait_verified_summary(self, device, raid_preview, limit=40):
        # Values are right aligned and OCR emits them as different blocks.
        # Match both known rows on the same frame before advancing.
        until = time.monotonic() + limit
        while time.monotonic() < until:
            lines = self.observe(min(12, max(0.1, until - time.monotonic())), scale=3)
            if verified_summary(lines, device, raid_preview):
                print(f'Seen: summary targets /dev/{device}'
                      + (' and shows RAID 1 Mirror with two data drives' if raid_preview else ''),
                      flush=True)
                return
            time.sleep(1.5)
        raise RuntimeError(f'Did not verify summary rows for /dev/{device}; no disk confirmation sent')

    def wait_for_erase_confirmation(self, limit=40):
        # Tk's windowless dialog draws tiny buttons over the summary. Only
        # approve a frame that contains both the exact target warning and Yes.
        until = time.monotonic() + limit
        while time.monotonic() < until:
            lines = self.observe(min(12, max(0.1, until - time.monotonic())), scale=3, centered_dialog=True)
            warning = locate(lines, 'ALL partitions and data on')
            target = locate(lines, '/dev/vda will be destroyed')
            confirm = locate(lines, 'Continue')
            yes = locate(lines, 'Yes')
            if warning and target and confirm and yes and warning[1] < target[1] < confirm[1] < yes[1]:
                print('Seen: explicit /dev/vda erase confirmation and Yes button', flush=True)
                return yes
            time.sleep(1.5)
        raise RuntimeError('Did not see full /dev/vda confirmation and Yes together; no disk confirmation sent')

    def dwell(self, label, phrase, seconds=100):
        started = time.monotonic()
        while time.monotonic() - started < seconds:
            self.wait(label, phrase, limit=15)
            time.sleep(min(10, max(0, seconds - (time.monotonic() - started))))
        self.wait(label, phrase, limit=15)

    def next(self):
        self.key('alt', 'n')

    def field(self, label, text):
        x, y, _, y2 = self.wait(label, label)
        self.click(x + 235, (y + y2) // 2)
        for character in text:
            self.key(character)

    def close(self):
        self.stream.close()
        self.sock.close()


def click_phrase(display, label, phrase, scale=2):
    x, y, x2, y2 = display.wait(label, phrase, scale=scale)
    display.click((x + x2) // 2, (y + y2) // 2)


def select_data_mirror(display):
    click_phrase(display, 'RAID planning button', 'Plan data RAID')
    display.wait('RAID picker', 'Choose blank data drives')
    # Sizes disambiguate the real disk list rows from the underlying
    # boot-drive selector. A failure here never reaches the erase dialog.
    click_phrase(display, 'first blank RAID disk', '8.0 GiB')
    # After the first row is highlighted, sparse OCR at 2x can read
    # the unselected second row as 'T50 Gib'. The captured frame is
    # readable at 3x without relaxing the required size match.
    click_phrase(display, 'second blank RAID disk', '12.0 GiB', scale=3)
    # The recommendation wraps and is not the actual selection. Single
    # stays selected after adding drive two; choose Mirror explicitly.
    display.wait('two-drive capacity observed', 'Btrfs about 20.0 GiB', scale=3)
    click_phrase(display, 'current layout selector', 'Single JBOD', scale=3)
    display.wait('layout menu opened', 'RAID 0 Stripe', scale=3)
    # Tk's readonly combobox opens a Listbox; Ctrl+Home selects the
    # top layout (RAID 1 for two drives), Return commits that selection.
    display.key('ctrl', 'home')
    display.key('ret')
    display.wait('mirror selected', 'Can tolerate one disk failure', scale=3)
    # The dialog owns this shortcut and permits it only with a valid
    # proposal. Saving the review does not touch any disk.
    display.key('alt', 's')
    display.wait('saved RAID1 proposal with two disks', 'RAID 1 Mirror 2 data drive(s)', scale=2)


def gui_install(qemu, iso, work, evidence, raid_preview=False):
    with (evidence / 'live-qemu.log').open('wb') as log:
        args = qemu + ['-cdrom', str(iso), '-boot', 'once=d',
                       '-qmp', f'unix:{work / "screen.sock"},server=on,wait=off',
                       '-serial', f'file:{evidence / "live-serial.log"}',
                       '-netdev', 'user,id=lan,restrict=on', '-device', 'virtio-net-pci,netdev=lan']
        vm = subprocess.Popen(args, stdout=log, stderr=log)
        display = None
        try:
            display = Display(vm, work / 'screen.sock', evidence)
            display.wait('welcome', 'Welcome to LightNAS Installer',
                         'Set up your LightNAS appliance in a few guided steps', limit=420)
            display.next()
            display.wait('disk page', 'Available installation drives')
            if raid_preview:
                boot_device = display.wait_raid_boot_row()
                select_data_mirror(display)
            else:
                boot_device = 'vda'
                display.dwell('disk page before confirmation', 'Available installation drives')
                click_phrase(display, 'disposable /dev/vda', '/dev/vda')
            display.next()
            display.wait('regional page', 'Regional Settings')
            display.next()
            display.wait('credential page', 'Administrator Account')
            display.field('Password 6 minimum', 'lightnasqaguest')
            if not raid_preview:
                display.dwell('credential page before confirmation', 'Administrator Account')
            # Keyboard Tab from Password advances to Confirm password.
            display.key('tab')
            for character in 'lightnasqaguest':
                display.key(character)
            display.next()
            display.wait('network page', 'Network Configuration')
            display.next()
            display.wait_verified_summary(boot_device, raid_preview)
            if raid_preview:
                return  # This qualification never advances to disk confirmation.
            display.next()
            x, y, x2, y2 = display.wait_for_erase_confirmation()
            display.click((x + x2) // 2, (y + y2) // 2)
            display.wait('graphical progress', 'Installation progress and the final reboot', 'Preparing installation', 'Installing LightNAS')
            display.wait('GUI confirmed success', 'Installation completed', 'Installation complete', limit=1200)
        finally:
            vm.terminate()
            try:
                vm.wait(timeout=12)
            except subprocess.TimeoutExpired:
                vm.kill()
                vm.wait()
            if display:
                display.close()


def disk_only(qemu, evidence):
    with socket.socket() as port:
        port.bind(('127.0.0.1', 0))
        number = port.getsockname()[1]
    with (evidence / 'installed-qemu.log').open('wb') as log:
        vm = subprocess.Popen(qemu + ['-boot', 'order=c',
                                      '-netdev', f'user,id=lan,restrict=on,hostfwd=tcp:127.0.0.1:{number}-:3080',
                                      '-device', 'virtio-net-pci,netdev=lan',
                                      '-serial', f'file:{evidence / "installed-serial.log"}'], stdout=log, stderr=log)
        try:
            until = time.monotonic() + 480
            context = ssl._create_unverified_context()  # disposable appliance-generated certificate only
            while time.monotonic() < until and vm.poll() is None:
                connection = http.client.HTTPSConnection('127.0.0.1', number, timeout=4, context=context)
                try:
                    connection.request('GET', '/')
                    response = connection.getresponse()
                    if response.status == 200 and b'<title>LightNAS' in response.read(32768):
                        print('PASS: disk-only boot served the LightNAS page over HTTPS', flush=True)
                        return
                except (OSError, http.client.HTTPException):
                    pass
                finally:
                    connection.close()
                time.sleep(4)
            raise RuntimeError('Disk-only guest did not return the LightNAS HTTPS page')
        finally:
            vm.terminate()
            try:
                vm.wait(timeout=12)
            except subprocess.TimeoutExpired:
                vm.kill()
                vm.wait()



def fixture_picker_rows(lines, image, details=False):
    """Recognize the real whiptail disk list and its highlighted row."""
    if not locate(lines, 'ALL DATA on the selected disk will be erased'):
        return None
    box_by_device = {}
    aliases = {'devloop0':'loop', 'devloopo':'loop', '7devloop0':'loop',
               '7devloopo':'loop', 'devsr0':'cd', '7devsr0':'cd',
               'devsro':'cd', '7devsro':'cd',
               'devvda':'target', '7devvda':'target'}
    tokens = [item for line in lines for item in line]
    for text, left, top, right, bottom in tokens:
        name = aliases.get(''.join(words(text)))
        if name:
            if name in box_by_device:
                return None
            box_by_device[name] = (left, top, right, bottom)
    if set(box_by_device) != {'loop','cd','target'}:
        return None
    names = sorted(box_by_device, key=lambda name: box_by_device[name][1])
    _, y, _, y2 = box_by_device['target']
    if not any(''.join(words(text)) in {'40g','406'} and min(b,y2)>max(a,y)
               for text, _, a, _, b in tokens):
        return None
    pixels = image.convert('RGB').load()
    active = []
    for name, (x,y,x2,y2) in box_by_device.items():
        area = [(i,j) for i in range(x, x2) for j in range(y,y2)]
        if area and sum(pixels[i,j] == (168,0,0) for i,j in area) / len(area) > .35:
            active.append(name)
    if len(active) != 1:
        return None
    if details:
        return names, box_by_device, active[0]
    return names.index(active[0]), names.index('target')


def text_glyph_mask(image, box):
    # Whiptail inverts the device row from black-on-gray to gray-on-red.
    # Normalize both palettes to the identical glyph bitmask.
    colors = list(image.convert('RGB').crop(box).getdata())
    plain = {(0,0,0), (168,168,168)}
    selected = {(168,0,0), (168,168,168)}
    found = set(colors)
    if found == plain:
        ink, marked = (0,0,0), False
    elif found == selected:
        ink, marked = (168,168,168), True
    else:
        return None
    return tuple(px == ink for px in colors), marked


def fixture_picker_anchor(lines, image):
    selection = fixture_picker_rows(lines, image, details=True)
    if selection is None:
        return None
    names, boxes, active = selection
    left, top, right, bottom = boxes['target']
    size = next((item for line in lines for item in line if ''.join(words(item[0])) in {'40g','406'}
                 and min(item[4],bottom)>max(item[2],top)), None)
    if size is None:
        return None
    box = (left, top, size[3], bottom)
    target = text_glyph_mask(image, box)
    if target is None:
        return None
    prompt = locate(lines, 'ALL DATA on the selected disk will be erased')
    return (image.size, names, boxes, box, target[0], prompt, image.crop(prompt).tobytes())


def fixture_picker_highlight(image, anchor):
    size, names, boxes, box, glyphs, prompt, prompt_bytes = anchor
    if image.size != size or image.crop(prompt).tobytes() != prompt_bytes:
        return None
    target = text_glyph_mask(image, box)
    if target is None or target[0] != glyphs:
        return None
    marks = [i for i,name in enumerate(names)
             if (row := text_glyph_mask(image, boxes[name])) is not None and row[1]]
    if len(marks) != 1 or target[1] != (marks[0] == names.index('target')):
        return None
    return marks[0], names.index('target')


def select_fixture_keyboard_disk(display):
    from PIL import Image
    anchor = None
    for _ in range(3):
        until = time.monotonic() + 20
        while time.monotonic() < until:
            lines = display.observe(8, scale=2)
            with Image.open(display.evidence / 'last-screen.ppm') as frame:
                if anchor is None:
                    anchor = fixture_picker_anchor(lines, frame)
                selection = fixture_picker_highlight(frame, anchor) if anchor is not None else None
            if selection:
                break
            time.sleep(0.5)
        else:
            raise RuntimeError('Could not verify disposable disk picker and highlighted row')
        current, target = selection
        if current == target:
            print('Verified highlighted read-only 40 GiB fixture disk', flush=True)
            return anchor
        display.key('down' if current < target else 'up')
    raise RuntimeError('Disposable disk was not highlighted; no selection sent')


def keyboard_cancel_before_erase(display):
    """Exercise the account prompts on a disposable, read-only guest disk."""
    display.key('down')  # Network is the first item; disk selection is second.
    display.key('ret')
    select_fixture_keyboard_disk(display)
    display.key('ret')
    display.wait('administrator username', 'Administrator username', scale=2)
    display.key('ret')  # Keep the fixture's default login and hostname.
    display.wait('hostname', 'Hostname', scale=2)
    display.key('ret')
    display.wait('masked password prompt', 'Password at least 6 characters', scale=2)
    for letter in 'fixtureonly':
        display.key(letter)
    display.key('ret')
    display.wait('masked password verification', 'Confirm password', scale=2)
    # No input follows Escape except read-only screenshots. In particular, no
    # second password, erase permission, or affirmative confirmation is sent.
    display.key('esc')
    display.wait('installer menu after cancellation', 'Select next step', scale=2)


def normalized_yes_from_dialog(frame, no):
    import io
    from PIL import Image, ImageOps
    img = frame.convert('RGB')
    xmin, top, _, bottom = no
    red = (168,0,0)
    marks = [(x,y) for x in range(xmin) for y in range(max(0,top-4),min(img.height,bottom+4))
             if img.getpixel((x,y)) == red]
    if not marks:
        return False
    xs, ys = zip(*marks)
    box = (min(xs),min(ys),max(xs)+1,max(ys)+1)
    if not (30 <= box[2]-box[0] <= 75 and 12 <= box[3]-box[1] <= 20):
        return False
    patch = img.crop(box)
    colors = set(patch.getdata())
    if colors != {red,(168,168,168)}:
        return False
    mask = Image.new('L',patch.size)
    mask.putdata([255 if px == red else 0 for px in patch.getdata()])
    mask = ImageOps.expand(mask,border=6,fill=255).resize(((mask.width+12)*4,(mask.height+12)*4),Image.Resampling.NEAREST)
    payload = io.BytesIO()
    mask.save(payload,format='PNG')
    result = subprocess.run(['tesseract','stdin','stdout','--psm','7'],
                            input=payload.getvalue(),capture_output=True,timeout=5)
    return result.returncode == 0 and result.stdout.strip() == b'<Yes>'


def keyboard_fixture_erase_ready(lines, frame, disk_glyph=None):
    # One frame must identify the exact disk, the destructive dialog, and
    # the newly highlighted Yes button. Never accept a generic Yes dialog.
    warning = locate(lines, 'PERMANENTLY ERASE ALL DATA')
    if not warning or not locate(lines, 'install LightNAS'):
        return False
    no = locate(lines, 'No')
    if no is None or (168,0,0) in set(frame.convert('RGB').crop(no).getdata()):
        return False
    if disk_glyph is None:  # Raw OCR path covered by the synthetic fixture only.
        yes = locate(lines, 'Yes')
        return bool(locate(lines, '/dev/vda') and yes and
                    (168,0,0) in set(frame.convert('RGB').crop(yes).getdata()))
    if not locate(lines, 'Confirm destructive installation') or not locate(lines, 'as lightnas'):
        return False
    width, height, glyphs = disk_glyph
    # OCR provides candidate coordinates, not device identity. Recover the
    # precise /dev/vda glyph mask from its previously attested picker row.
    matches = set()
    for word, x, y, _, y2 in (item for line in lines for item in line):
        if 'dev' not in ''.join(words(word)) or min(y2,warning[3]) <= max(y,warning[1]):
            continue
        for dx in (-1,0,1):
            for dy in (-1,0,1):
                box = (x+dx,y+dy,x+dx+width,y+dy+height)
                if text_glyph_mask(frame,box) == (glyphs,False):
                    matches.add(box)
    return len(matches) == 1 and normalized_yes_from_dialog(frame,no)


def keyboard_install_fixture(display):
    from PIL import Image
    display.key('down')
    display.key('ret')
    anchor = select_fixture_keyboard_disk(display)
    x,y,x2,y2 = anchor[2]['target']
    with Image.open(display.evidence / 'last-screen.ppm') as frame:
        verified = text_glyph_mask(frame,(x,y,x2,y2))
    if verified is None or not verified[1]:
        raise RuntimeError('Could not attest target glyphs from highlighted picker row')
    disk_glyph = (x2-x,y2-y,verified[0])
    display.key('ret')
    display.wait('administrator username', 'Administrator username', scale=2)
    display.key('ret')
    display.wait('hostname', 'Hostname', scale=2)
    display.key('ret')
    display.wait('masked password prompt', 'Password at least 6 characters', scale=2)
    for letter in 'fixtureonly':
        display.key(letter)
    display.key('ret')
    display.wait('masked password verification', 'Confirm password', scale=2)
    for letter in 'fixtureonly':
        display.key(letter)
    display.key('ret')
    display.wait('explicit destructive disk review', 'PERMANENTLY ERASE ALL DATA', scale=2)
    display.key('left')  # Default is No. Verify the chosen Yes before Enter.
    until = time.monotonic() + 14
    while time.monotonic() < until:
        lines = display.observe(6, scale=2)
        with Image.open(display.evidence / 'last-screen.ppm') as frame:
            if keyboard_fixture_erase_ready(lines, frame, disk_glyph):
                break
        time.sleep(0.4)
    else:
        raise RuntimeError('Explicit confirmation for /dev/vda and highlighted Yes not verified; no erase authorized')
    display.key('ret')
    display.wait('installer successful completion', 'LightNAS installed', limit=720, scale=2)


def keyboard_boot_preview(qemu, iso, work, evidence, cancel_at_password=False, install_fixture=False):
    # Boot the ISO's real kernel/initrd with the keyboard menu parameters.
    # Preview mode sends no input. Cancel mode does not authorize erase.
    grub = work / 'boot/grub/grub.cfg'
    grub.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(['xorriso', '-osirrox', 'on', '-indev', str(iso),
                    '-extract', '/live', str(work / 'live'),
                    '-extract', '/boot/grub/grub.cfg', str(grub)],
                   check=True, capture_output=True)
    validator = runpy.run_path(str(Path(__file__).with_name('verify-iso-keyboard-menu.py')))
    kernel, initrd, boot_args = validator['keyboard_boot_inputs'](work)
    print(f'Keyboard preview from packaged GRUB entry: {kernel.name} and {initrd.name}', flush=True)
    endpoint = work / 'keyboard.sock'
    with (evidence / 'keyboard-qemu.log').open('wb') as log:
        vm = subprocess.Popen(qemu + [
            '-cdrom', str(iso), '-kernel', str(kernel), '-initrd', str(initrd),
            '-append', ' '.join(boot_args),
            '-qmp', f'unix:{endpoint},server=on,wait=off',
            '-serial', f'file:{evidence / "keyboard-serial.log"}',
            '-netdev', 'user,id=lan,restrict=on', '-device', 'virtio-net-pci,netdev=lan',
        ], stdout=log, stderr=log)
        display = None
        try:
            display = Display(vm, endpoint, evidence)
            display.wait('native keyboard-only installer menu', 'Select next step', limit=360, scale=2)
            display.wait('storage menu item', 'Select destination disk and install', scale=2)
            if cancel_at_password:
                keyboard_cancel_before_erase(display)
            elif install_fixture:
                keyboard_install_fixture(display)
        finally:
            try:
                if display:
                    display.close()
            finally:
                vm.terminate()
                try:
                    vm.wait(timeout=12)
                except subprocess.TimeoutExpired:
                    vm.kill()
                    vm.wait()


def digest_of(path):
    with path.open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def main():
    modes = {'--raid-preview', '--keyboard-preview', '--keyboard-cancel', '--keyboard-install-fixture'}
    if len(sys.argv) not in (4, 5) or (len(sys.argv) == 5 and sys.argv[4] not in modes):
        raise SystemExit('usage: iso-qemu-gui-dwell.py ISO SHA256 EVIDENCE_DIRECTORY [--raid-preview|--keyboard-preview|--keyboard-cancel|--keyboard-install-fixture]')
    mode = sys.argv[4] if len(sys.argv) == 5 else None
    iso = Path(sys.argv[1]).resolve(strict=True)
    digest = sys.argv[2].lower()
    evidence = Path(sys.argv[3]).resolve()
    if iso.suffix != '.iso' or not re.fullmatch('[0-9a-f]{64}', digest):
        raise ValueError('Expected a candidate ISO file and exact SHA-256')
    if digest_of(iso) != digest:
        raise ValueError('ISO checksum differs from the pinned candidate')
    print(f'Testing ISO SHA-256: {digest}', flush=True)
    evidence.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='lightnas-gui-') as folder:
        work = Path(folder)
        disk = work / 'BLANK-GUI-ONLY.qcow2'
        subprocess.run(['qemu-img', 'create', '-f', 'qcow2', str(disk), '40G'], check=True)
        qemu = ['qemu-system-x86_64', '-machine', 'q35', '-m', '3072', '-smp', '2', '-vga', 'std',
                '-display', 'none', '-monitor', 'none', '-no-reboot',
                '-device', 'qemu-xhci,id=xhci', '-device', 'usb-tablet,bus=xhci.0',
                '-drive', f'file={disk},if=virtio,format=qcow2']
        if mode == '--keyboard-install-fixture':
            if not disk.is_file() or disk.is_symlink() or disk.parent != work:
                raise RuntimeError('Only the private disposable fixture may be erased')
            original = digest_of(disk)
            print('RUN: full keyboard fixture install (not graphical)', flush=True)
            keyboard_boot_preview(qemu, iso, work, evidence, install_fixture=True)
            if original == digest_of(disk):
                raise RuntimeError('Keyboard installation wrote no data to the disposable disk')
            disk_only(qemu, evidence)
            print('PASS: full keyboard install and disk-only HTTPS', flush=True)
        elif mode in {'--keyboard-preview', '--keyboard-cancel'}:
            original = digest_of(disk)
            cancel = mode == '--keyboard-cancel'
            if cancel:
                qemu[-1] += ',readonly=on'  # The only fixture drive is never writable.
            keyboard_boot_preview(qemu, iso, work, evidence, cancel_at_password=cancel)
            if original != digest_of(disk):
                raise RuntimeError('Disposable disk changed at keyboard installer preview')
            result = 'canceled at masked password verification' if cancel else 'reached its menu'
            print(f'PASS: keyboard installer {result} without writing to the disk', flush=True)
        elif mode == '--raid-preview':
            images = [disk]
            for slot, size in enumerate(('8G', '12G'), start=1):
                extra = work / f'BLANK-RAID-{slot}.qcow2'
                subprocess.run(['qemu-img', 'create', '-f', 'qcow2', str(extra), size], check=True)
                images.append(extra)
                qemu += ['-drive', f'file={extra},if=none,format=qcow2,id=data{slot}',
                         '-device', f'virtio-blk-pci,drive=data{slot},serial=LIGHTNASRAID{slot}']
            original = [digest_of(path) for path in images]
            gui_install(qemu, iso, work, evidence, raid_preview=True)
            if original != [digest_of(path) for path in images]:
                raise RuntimeError('One or more disposable disks changed during RAID preview')
            print('PASS: real multi-drive RAID preview left all three disks byte-for-byte unchanged', flush=True)
        elif mode is None:
            gui_install(qemu, iso, work, evidence)
            disk_only(qemu, evidence)
        else:
            raise RuntimeError('Validated installer test mode has no dispatch handler')


if __name__ == '__main__':
    main()
