import csv
import io
import json
import os
from pathlib import Path
import subprocess as sp
import sys
import time
import shutil
import signal
import re
import shlex

mode, binary, output = sys.argv[1:]
backend = "portal" if mode.startswith("portal") else "kdialog" if mode == "kdialog" else "zenity"
out = Path(output).resolve()
out.mkdir(parents=True, exist_ok=True)
capture_moments = {}
env = os.environ.copy()
env['GSETTINGS_BACKEND'] = 'memory'
for kind in ('config', 'data', 'cache', 'runtime'):
    directory = out / kind
    directory.mkdir(exist_ok=True, mode=0o700)
    env['XDG_' + kind.upper() + ('_DIR' if kind == 'runtime' else '_HOME')] = str(directory)
if backend != 'portal':
    env['DBUS_SESSION_BUS_ADDRESS'] = 'unix:path=/tmp/lightwell-missing-bus'

def run(*args):
    return sp.check_output(args, text=True, stderr=sp.DEVNULL, timeout=10).strip()

def key(*keys):
    run('xdotool', 'key', '--clearmodifiers', *keys)

def window(title):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        try:
            return run('xdotool', 'search', '--onlyvisible', '--name', '^' + title + '$').splitlines()[0]
        except (sp.CalledProcessError, IndexError):
            if app.poll() is not None:
                raise RuntimeError('App exited before opening ' + title)
            time.sleep(.25)
    raise RuntimeError('Window missing: ' + title)

def capture(wid, name):
    target = out / (name + '.png')
    run('import', '-window', wid, str(target))
    capture_moments[name] = time.monotonic()
    large = out / 'ocr.png'
    preprocess = ['convert', str(target), '-resize', '200%']
    if any(word in name for word in ('picker', 'folder', 'selection')):
        preprocess += ['-threshold', '80%']
    run(*preprocess, str(large))
    text = run('tesseract', str(large), 'stdout', '--psm', '11', 'tsv')
    rows = list(csv.DictReader(io.StringIO(text), delimiter='\t'))
    for row in rows:
        for dimension in ('left', 'top', 'width', 'height'):
            row[dimension] = str(int(row[dimension]) // 2)
    return target, rows, ' '.join(r['text'] for r in rows if r.get('text'))

def wait_text(wid, name, text, timeout=45, stable=True):
    deadline = time.monotonic() + timeout
    last = ''
    previous = None
    while time.monotonic() < deadline:
        target, rows, last = capture(wid, name)
        signature = [(r.get('text'), r['left'], r['top']) for r in rows]
        if text.lower() in last.lower() and (not stable or signature == previous):
            print('visible:', name, text, flush=True)
            return rows
        previous = signature
        time.sleep(.25)
    raise RuntimeError('Missing visible text ' + repr(text) + ': ' + last)

def click(wid, x, y):
    run('xdotool', 'mousemove', '--window', wid, str(x), str(y), 'click', '1')

def click_word(wid, rows, word):
    candidates = [r for r in rows if (r.get('text') or '').lower().strip('.,') == word.lower()]
    if not candidates:
        raise RuntimeError('Missing clickable word ' + word)
    r = candidates[-1]
    click(wid, int(r['left']) + int(r['width']) // 2, int(r['top']) + int(r['height']) // 2)

def picker():
    expected = 'xdg-desktop-portal-gtk' if backend == 'portal' else 'kdialog' if backend == 'kdialog' else 'zenity'
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        try:
            ids = run('xdotool', 'search', '--onlyvisible', '--name', '.').splitlines()
        except sp.CalledProcessError:
            ids = []
        for wid in ids:
            try:
                pid = run('xdotool', 'getwindowpid', wid)
                exe = os.readlink('/proc/' + pid + '/exe')
            except (sp.CalledProcessError, OSError):
                continue
            if exe.endswith('/' + expected):
                run('xdotool', 'windowmove', wid, '0', '0')
                run('xdotool', 'windowsize', wid, '1096', '822')
                run('xdotool', 'windowfocus', '--sync', wid)
                return wid, exe
        time.sleep(.25)
    raise RuntimeError('Native picker missing for backend ' + expected)

providers = {name: shutil.which(name) for name in ('zenity', 'kdialog')}
command_dir = out / 'commands'
if backend != 'portal':
    command_dir.mkdir(exist_ok=True)
    for directory in os.environ['PATH'].split(os.pathsep):
        base = Path(directory)
        if not base.is_dir():
            continue
        for executable in base.iterdir():
            if executable.name in ('zenity', 'kdialog') or not executable.is_file() or not os.access(executable, os.X_OK):
                continue
            target = command_dir / executable.name
            if not target.exists():
                target.symlink_to(executable)
    if backend in ('zenity', 'kdialog'):
        assert providers[backend], 'Backend not installed: ' + backend
        (command_dir / backend).symlink_to(providers[backend])
    env['PATH'] = str(command_dir)
env['QT_QPA_PLATFORM'] = 'xcb'

def choose_folder(stage):
    wid, executable = picker()
    rows = wait_text(wid, stage + '-picker', 'Cancel')
    if backend == 'kdialog':
        home = [r for r in rows if (r.get('text') or '').lower() in ('home', Path.home().name.lower()) and int(r['left']) < 150]
        assert home, 'Home sidebar missing'
        r = home[-1]
        click(wid, int(r['left']) + int(r['width']) // 2, int(r['top']) + int(r['height']) // 2)
    else:
        key('alt+Home')
    run('xdotool', 'mousemove', '--window', wid, '1000', '500')
    rows = wait_text(wid, stage + '-folder', 'dialog-proof')
    click_word(wid, rows, 'dialog-proof')
    _, rows, _ = capture(wid, stage + '-selection')
    candidates = [r for r in rows if (r.get('text') or '').lower() in ('open', 'select', 'choose', 'ok') and int(r['left']) > 500 and int(r['top']) > 600]
    if candidates:
        button = max(candidates, key=lambda r: int(r['top']))
        click(wid, int(button['left']) + int(button['width']) // 2, int(button['top']) + int(button['height']) // 2)
    elif backend == 'kdialog':
        click(wid, 1046, 768)
    else:
        key('alt+s' if backend == 'portal' else 'alt+o')
    wait_text(appwin, stage + '-loaded', 'dialog-proof')
    return executable

def inspect_source(stage):
    run('xdotool', 'windowfocus', '--sync', appwin)
    key('ctrl+k')
    run('xdotool', 'type', '--clearmodifiers', '--delay', '45', 'crate root')
    wait_text(appwin, stage + '-search', 'crate root')
    click(appwin, 750, 75)
    wait_text(appwin, stage + '-selected', 'SOURCE')
    click(appwin, 1100, 542)
    wait_text(appwin, stage + '-source', 'folder selection worked')

def no_visible_picker():
    ids = run('xdotool', 'search', '--onlyvisible', '--name', '.').splitlines()
    for wid in ids:
        try:
            pid = run('xdotool', 'getwindowpid', wid)
            name = Path(os.readlink('/proc/' + pid + '/exe')).name
        except (OSError, sp.CalledProcessError):
            continue
        if name in ('zenity', 'kdialog', 'xdg-desktop-portal-gtk'):
            raise RuntimeError('Unexpected native picker left visible after dismissal: ' + name)

def dismiss_old_portal_picker():
    count = 0
    ids = run('xdotool', 'search', '--onlyvisible', '--name', '.').splitlines()
    for wid in ids:
        try:
            pid = run('xdotool', 'getwindowpid', wid)
            name = Path(os.readlink('/proc/' + pid + '/exe')).name
        except (OSError, sp.CalledProcessError):
            continue
        assert name not in ('zenity', 'kdialog'), 'An automatic fallback opened after portal loss'
        if name == 'xdg-desktop-portal-gtk':
            run('xdotool', 'windowraise', wid)
            run('xdotool', 'windowfocus', '--sync', wid)
            rows = wait_text(wid, '05-orphaned-backend-picker', 'Cancel')
            click_word(wid, rows, 'Cancel')
            count += 1
    if count:
        wait_text(appwin, '05-after-owned-dialog-cleanup', 'folder selection worked')
    no_visible_picker()
    return count

def break_display_helper():
    helper = command_dir / 'zenity'
    helper.unlink()
    helper.write_text('#!/bin/sh\nunset DISPLAY WAYLAND_DISPLAY\nexport GDK_BACKEND=x11 LC_ALL=C\nexec ' + shlex.quote(providers['zenity']) + ' "$@"\n')
    helper.chmod(0o700)

def restore_display_helper():
    helper = command_dir / 'zenity'
    helper.unlink()
    helper.symlink_to(providers['zenity'])

if mode == 'display-failure':
    break_display_helper()

env.update({'ZENITY_OK': '77', 'ZENITY_CANCEL': '78', 'ZENITY_ESC': '79', 'G_MESSAGES_DEBUG': 'lightwell'})
log = (out / 'app.log').open('w')
app = sp.Popen([binary], env=env, stdout=log, stderr=sp.STDOUT)
try:
    appwin = window('Lightwell')
    run('xdotool', 'windowmove', appwin, '0', '0')
    run('xdotool', 'windowsize', appwin, '1280', '850')
    run('xdotool', 'windowfocus', '--sync', appwin)
    wait_text(appwin, '01-empty', 'Open a project folder')
    click(appwin, 540, 485)
    if mode == 'display-failure':
        wait_text(appwin, '01-empty-display-error', 'open display')
        no_visible_picker()
        restore_display_helper()
        run('xdotool', 'windowfocus', '--sync', appwin)
        click(appwin, 100, 100)
        key('Tab', 'Return')
    executable = choose_folder('02')
    inspect_source('03')
    result = {'case': mode, 'backend': executable, 'opened_expected_workspace': True,
              'source_marker_visible': True}
    if mode == 'display-failure':
        break_display_helper()
        result['empty_display_failure_visible_and_recovered'] = True
        click(appwin, 540, 27)
        wait_text(appwin, '04-display-error', 'open display')
        wait_text(appwin, '04-display-error', 'folder selection worked')
        no_visible_picker()
        result['real_display_failure_visible_and_source_preserved'] = True
        restore_display_helper()
    elif mode == 'portal-loss':
        click(appwin, 540, 27)
        pickwin, _ = picker()
        wait_text(pickwin, '04-before-service-loss-picker', 'Cancel')
        reply = run('gdbus', 'call', '--session', '--dest', 'org.freedesktop.DBus',
                    '--object-path', '/org/freedesktop/DBus', '--method',
                    'org.freedesktop.DBus.GetConnectionUnixProcessID', 'org.freedesktop.portal.Desktop')
        pid = int(re.search(r'(?:uint32\s+|\()(\d+)', reply).group(1))
        assert Path(os.readlink('/proc/' + str(pid) + '/exe')).name == 'xdg-desktop-portal'
        started = time.monotonic()
        os.kill(pid, signal.SIGKILL)
        run('xdotool', 'windowraise', appwin)
        run('xdotool', 'windowfocus', '--sync', appwin)
        wait_text(appwin, '05-portal-error', 'portal disappeared', timeout=10, stable=False)
        elapsed = capture_moments['05-portal-error'] - started
        assert elapsed < 5, elapsed
        wait_text(appwin, '05-portal-error', 'folder selection worked')
        result['orphaned_backend_windows_dismissed'] = dismiss_old_portal_picker()
        result.update({'portal_disappearance_reported': True,
                       'source_preserved_after_portal_loss': True,
                       'no_automatic_fallback_picker': True,
                       'error_capture_seconds': round(elapsed, 3)})
    if mode in ('display-failure', 'portal-loss'):
        run('xdotool', 'windowfocus', '--sync', appwin)
        click(appwin, 540, 27)
        choose_folder('06-retry')
        inspect_source('07-retry')
        _, _, retry_view = capture(appwin, '07-retry-final')
        assert 'could not finish choosing' not in retry_view.lower() and 'could not open a folder picker' not in retry_view.lower(), retry_view
        result['retry_succeeded_and_error_cleared'] = True
    for control in ('Cancel', 'Escape'):
        click(appwin, 540, 27)
        pickwin, _ = picker()
        rows = wait_text(pickwin, '08-' + control.lower() + '-picker', 'Cancel')
        if control == 'Cancel':
            click_word(pickwin, rows, 'Cancel')
        else:
            key('Escape')
        wait_text(appwin, '09-after-' + control.lower(), 'folder selection worked')
        no_visible_picker()
        _, _, visible = capture(appwin, '10-' + control.lower() + '-final')
        assert 'Could not finish choosing' not in visible and 'Could not open a folder picker' not in visible, visible
        result[control.lower() + '_quiet_and_source_preserved'] = True
    (out / 'result.json').write_text(json.dumps(result, indent=2) + '\n')
    print(json.dumps(result), flush=True)
finally:
    app.terminate()
    try:
        app.wait(timeout=10)
    except sp.TimeoutExpired:
        app.kill()
        app.wait()
    log.close()
