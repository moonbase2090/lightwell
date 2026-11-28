import csv
import io
import json
import os
from pathlib import Path
import subprocess as sp
import sys
import time
import shutil

mode, binary, output = sys.argv[1:]
out = Path(output).resolve()
out.mkdir(parents=True, exist_ok=True)
env = os.environ.copy()
env['GSETTINGS_BACKEND'] = 'memory'
for kind in ('config', 'data', 'cache', 'runtime'):
    directory = out / kind
    directory.mkdir(exist_ok=True, mode=0o700)
    env['XDG_' + kind.upper() + ('_DIR' if kind == 'runtime' else '_HOME')] = str(directory)
if mode != 'portal':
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

def wait_text(wid, name, text):
    deadline = time.monotonic() + 45
    last = ''
    previous = None
    while time.monotonic() < deadline:
        target, rows, last = capture(wid, name)
        signature = [(r.get('text'), r['left'], r['top']) for r in rows]
        if text.lower() in last.lower() and signature == previous:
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
    expected = 'xdg-desktop-portal-gtk' if mode == 'portal' else 'kdialog' if mode == 'kdialog' else 'zenity'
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
if mode != 'portal':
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
    if mode in ('zenity', 'kdialog'):
        assert providers[mode], 'Backend not installed: ' + mode
        (command_dir / mode).symlink_to(providers[mode])
    env['PATH'] = str(command_dir)
env['QT_QPA_PLATFORM'] = 'xcb'

def choose_folder(stage):
    wid, executable = picker()
    rows = wait_text(wid, stage + '-picker', 'Cancel')
    if mode == 'kdialog':
        home = [r for r in rows if (r.get('text') or '').lower() in ('home', Path.home().name.lower()) and int(r['left']) < 150]
        assert home, 'Home sidebar missing'
        r = home[-1]
        click(wid, int(r['left']) + int(r['width']) // 2, int(r['top']) + int(r['height']) // 2)
    else:
        key('alt+Home')
    rows = wait_text(wid, stage + '-folder', 'dialog-proof')
    click_word(wid, rows, 'dialog-proof')
    _, rows, _ = capture(wid, stage + '-selection')
    candidates = [r for r in rows if (r.get('text') or '').lower() in ('open', 'select', 'choose', 'ok') and int(r['left']) > 500 and int(r['top']) > 600]
    if candidates:
        button = max(candidates, key=lambda r: int(r['top']))
        click(wid, int(button['left']) + int(button['width']) // 2, int(button['top']) + int(button['height']) // 2)
    elif mode == 'kdialog':
        click(wid, 1046, 768)
    else:
        key('alt+s' if mode == 'portal' else 'alt+o')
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

log = (out / 'app.log').open('w')
app = sp.Popen([binary], env=env, stdout=log, stderr=sp.STDOUT)
try:
    appwin = window('Lightwell')
    run('xdotool', 'windowmove', appwin, '0', '0')
    run('xdotool', 'windowsize', appwin, '1280', '850')
    run('xdotool', 'windowfocus', '--sync', appwin)
    wait_text(appwin, '01-empty', 'Open a project folder')
    click(appwin, 540, 485)
    if mode == 'failures':
        wait_text(appwin, '02-empty-error', 'Install zenity or kdialog')
        assert providers['zenity']
        (command_dir / 'zenity').symlink_to(providers['zenity'])
        run('xdotool', 'windowfocus', '--sync', appwin)
        click(appwin, 100, 100)
        key('Tab', 'Return')
    executable = choose_folder('03')
    inspect_source('04')
    if mode == 'failures':
        (command_dir / 'zenity').unlink()
        click(appwin, 540, 27)
        wait_text(appwin, '05-loaded-error', 'Install zenity or kdialog')
        wait_text(appwin, '05-loaded-error', 'folder selection worked')
        (command_dir / 'zenity').write_text('not executable\n')
        (command_dir / 'zenity').chmod(0o600)
        click(appwin, 540, 27)
        wait_text(appwin, '06-spawn-error', 'Permission denied')
        wait_text(appwin, '06-spawn-error', 'folder selection worked')
        (command_dir / 'zenity').unlink()
        (command_dir / 'zenity').symlink_to(providers['zenity'])
        click(appwin, 540, 27)
        executable = choose_folder('07-retry')
        inspect_source('08-retry')
    click(appwin, 540, 27)
    cancelwin, _ = picker()
    rows = wait_text(cancelwin, '09-cancel-picker', 'Cancel')
    click_word(cancelwin, rows, 'Cancel')
    wait_text(appwin, '10-after-cancel', 'folder selection worked')
    no_visible_picker()
    _, _, visible = capture(appwin, '11-final')
    assert 'dialog-proof' in visible.lower(), visible
    assert 'folder selection worked' in visible.lower(), visible
    assert 'Could not open a folder picker' not in visible, visible
    result = {'case': mode, 'backend': executable, 'opened_expected_workspace': True,
              'source_marker_visible': True, 'cancel_preserved_workspace_and_source': True,
              'no_picker_left_visible': True}
    if mode == 'failures':
        result.update({'empty_error_visible': True, 'loaded_error_preserved_source': True,
                       'spawn_error_visible': True, 'retry_succeeded_and_cleared_error': True})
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
