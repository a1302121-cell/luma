"""Release gate: run without arguments before XcodeGen; pass the staged IPA after zip."""
import hashlib
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parents[1]


def preflight():
    if sys.platform == 'darwin':
        clang = ['xcrun', '--sdk', 'iphoneos', 'clang', '-arch', 'arm64',
                 '-miphoneos-version-min=17.4']
    else:
        clang = ['clang', '-target', 'arm64-apple-ios16.0', '-isysroot',
                 os.getenv('LUMA_IOS_SDK', 'iPhoneOS16.5.sdk')]
    # Use the compiler's ObjC implementation check, not a binary string match.
    subprocess.run(clang + ['-fsyntax-only', '-fobjc-arc', '-fblocks',
                             '-Werror=incomplete-implementation', 'Luma/Overlay.m'],
                   cwd=ROOT, check=True)
    suites = sorted(ROOT.glob('tests/*.test.cjs'))
    required = set('protocol modules center items tmdb jellyfin emby external demo danmu '
                   'extras storage wushunyun journey bridge native_tokens player_state'.split())
    missing = required - {p.name.split('.')[0] for p in suites}
    if missing:
        raise SystemExit('Missing test files: ' + ', '.join(sorted(missing)))
    for suite in suites:
        print('Testing', suite.name, flush=True)
        subprocess.run(['node', '--test-reporter=tap', str(suite)], cwd=ROOT, check=True)


def verify(ipa):
    expected = plistlib.loads((ROOT / 'Luma/Info.plist').read_bytes())
    base = 'Payload/Luma.app/'
    with zipfile.ZipFile(ipa) as archive:
        names = archive.namelist()
        if len(names) != len(set(names)) or archive.testzip() is not None:
            raise SystemExit('Duplicate entry or CRC failure')
        actual = plistlib.loads(archive.read(base + 'Info.plist'))
        for field in ('CFBundleIdentifier', 'CFBundleExecutable',
                      'CFBundleShortVersionString', 'CFBundleVersion'):
            if not expected[field] or actual.get(field) != expected[field]:
                raise SystemExit('IPA mismatch: ' + field)
        with archive.open(base + actual['CFBundleExecutable']) as binary:
            if binary.read(4) not in (bytes.fromhex('cffaedfe'), bytes.fromhex('cafebabe'),
                                     bytes.fromhex('cafebabf')):
                raise SystemExit('Missing Mach-O header')
        for file in sorted((ROOT / 'Luma/Web').iterdir()):
            if file.suffix in ('.js', '.css', '.html') and file.is_file():
                if archive.read(base + 'Web/' + file.name) != file.read_bytes():
                    raise SystemExit('Outdated Web asset: ' + file.name)
    digest = hashlib.sha256()
    with open(ipa, 'rb') as src:
        for chunk in iter(lambda: src.read(1048576), b''):
            digest.update(chunk)
    print('Verified', actual['CFBundleShortVersionString'], actual['CFBundleVersion'],
          'SHA256', digest.hexdigest())


if __name__ == '__main__':
    if len(sys.argv) == 1:
        preflight()
    elif len(sys.argv) == 2:
        verify(sys.argv[1])
    else:
        raise SystemExit('usage: python3 scripts/release_gate.py [staged.ipa]')
