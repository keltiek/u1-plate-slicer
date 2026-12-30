"""U1 Plate Slicer source archive generator. AGPL-3.0-only."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from subprocess import check_call, check_output
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo, ZIP_STORED, ZIP_DEFLATED
import json
import os
import re
import shutil
import sys

HERE = Path(__file__).resolve().parent
LOCK = json.loads((HERE / 'lock.json').read_text())
NOTICES = (HERE / 'engine-notices.txt').read_text()
CACHE = Path(os.environ.get('WARMLAVA_ENGINE_CACHE',
             Path(os.environ.get('XDG_CACHE_HOME', Path.home() / '.cache')) / 'warmlava-engine')).resolve()
OUT = HERE.parent / 'output' / 'slicer'
NATIVE = HERE.parent / 'native'
EPOCH = (2000, 1, 1, 0, 0, 0)


def sha(path):
    digest = sha256()
    with path.open('rb') as f:
        while chunk := f.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def inputs():
    # Keep one source of truth for release version, source trees and patches.
    h = sha256()
    for key in ('snapmaker', 'orcaxr', 'emsdk', 'emscripten'):
        h.update((LOCK[key] + '\n').encode())
    for name in ('orcaxr.patch', 'snapmaker-wasm.patch', 'u1-headless.patch', 'u1-project.patch', 'build.sh'):
        h.update((HERE / name).read_bytes())
    return CACHE / (LOCK['version'] + '-' + h.hexdigest()[:16])


def archives():
    records = re.findall(r'^([A-Za-z0-9]+) / ([a-zA-Z0-9_.-]+)\n(https://\S+)\nSHA-256 ([a-f0-9]{64})$',
                         NOTICES, re.M)
    require(len(records) == len({x[0] for x in records}) == 16,
            'Review upstream archive list for this version')
    return records


def repack(source, target):
    # host ownership, mtimes and file creation order must not affect a release
    links = [p for p in source.rglob('*') if p.is_symlink()]
    require(not links, 'Refusing symlinks in source files: ' + str(links[:3]))
    check_call(['tar', '--sort=name', '--format=gnu', '--mtime=@0', '--owner=0',
                '--group=0', '--numeric-owner', '--mode=u+rwX,go+rX,go-w',
                '--use-compress-program=xz -4 -T1', '-cf', target, '-C', source.parent, source.name])


def library(record, dest):
    name, file, url, expected = record
    archive = CACHE / 'downloads' / name / file
    require(sha(archive) == expected, 'Unexpected source archive for ' + name)
    folder = dest / 'downloads' / name
    folder.mkdir(parents=True)
    if name not in ('Boost', 'CGAL', 'OpenEXR'):
        shutil.copyfile(archive, folder / file)
        return
    # Keep the library code and CMake support intact. Leave out CGAL sample
    # meshes, test keys, demonstrations, manuals and OpenEXR sample images.
    patterns = ['*.pem', '*.off', '*.obj', '*.ply', '*.3mf', '*.stl', '*.gcode', '*.exr']
    if name in ('Boost', 'CGAL'):
        patterns += ['*/doc', '*/docs', '*/documentation', '*/demo', '*/examples',
                     '*/tests', '*/example', '*/benchmark', '*/performance', '*/test_suite']
        if name == 'CGAL':
            patterns += ['*/test', '*/data']
        else:
            patterns += ['*/libs/*/test', '*/tools/*/test']
    with TemporaryDirectory() as work:
        root = Path(work) / name
        root.mkdir()
        check_call(['bsdtar', '-xf', archive, '-C', root, '--strip-components', '1',
                    *('--exclude=' + x for x in patterns)])
        if name == 'CGAL':
            # Its root CMakeLists unconditionally configures this directory,
            # even for headless builds where the docs target is disabled.
            check_call(['bsdtar', '-xf', archive, '-C', root, '--strip-components', '1',
                        '*/Documentation/doc/CMakeLists.txt'])
            # CGAL installs two empty Qt demo paths even with all GUI targets off.
            for path in ('resources', 'icons'):
                (root / 'GraphicsView/demo' / path).mkdir(parents=True, exist_ok=True)
        repack(root, folder / (name + '.tar.xz'))


def export(repo, revision, dest, files):
    require(check_output(['git', '-C', repo, 'rev-parse', 'HEAD'], text=True).strip() == revision,
            'Review source checkout ' + str(repo))
    dest.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory() as tmp:
        archive = Path(tmp) / 'files.tar'
        check_call(['git', '-C', repo, 'archive', '--format=tar', '-o', archive, revision, '--', *files])
        check_call(['bsdtar', '-xf', archive, '-C', dest])


def upstream(dest):
    base = inputs()
    with TemporaryDirectory() as work:
        root = Path(work) / 'sources'
        # Omit desktop-only UI, example models, Windows binaries and telemetry.
        export(base / 'orca', LOCK['snapmaker'], root / 'orca', [
            'CMakeLists.txt', 'LICENSE.txt', 'version.inc', 'cmake', 'deps', 'deps_src',
            'src/CMakeLists.txt', 'src/dev-utils', 'src/slicer_perf_test', 'src/Snapmaker_Orca.cpp', 'src/Snapmaker_Orca.hpp',
            'src/libslic3r', 'src/common_func', 'src/app_common', 'src/slic3r/*.hpp', 'src/slic3r/*.h',
            'src/slic3r/*.in', ':!deps/WebView2', ':!deps/mesa', ':!deps/GMP/gmp', ':!deps/MPFR/mpfr'])
        revision = check_output(['git', '-C', base / 'orca', 'rev-parse',
                                 LOCK['snapmaker'] + ':submodules/Profiles'], text=True).strip()
        export(base / 'orca/submodules/Profiles', revision, root / 'orca/resources/profiles',
               ['Snapmaker.json', 'Snapmaker'])
        (root / 'PROFILE-REVISION').write_text(revision + '\n')
        export(base / 'xr', LOCK['orcaxr'], root / 'xr', [
            'NOTICE.md', 'wasm/build_wasm_module_snapmaker.sh', 'wasm/shim-include',
            'wasm/slic3r_wasm.cpp', 'wasm/patches/untracked/src/libslic3r/oneapi',
            'wasm/patches/untracked/src/libslic3r/tbb',
            'wasm/patches/untracked/src/libslic3r/orcaxr_wasm_stubs_snapmaker.cpp'])
        repack(root, dest / 'sources.tar.xz')


def runtime(dest):
    # Include the SDK's runtime library sources and JS glue. Compilers and
    # normal build tools are installed by the pinned SDK bootstrap separately.
    sdk = CACHE / ('sdk-' + LOCK['emscripten'] + '-' + LOCK['emsdk'])
    em = sdk / 'upstream/emscripten'
    require(json.loads((em / 'emscripten-version.txt').read_text()) == LOCK['emscripten'],
            'Wrong Emscripten SDK')
    with TemporaryDirectory() as work:
        local = Path(work) / 'emscripten'
        local.mkdir()
        for name in ('src', 'system', 'tools'):
            shutil.copytree(em / name, local / name, symlinks=True,
                            ignore=shutil.ignore_patterns('__pycache__', '*.pyc', '*.exe'))
        for source in [em / f for f in ('LICENSE', 'AUTHORS', 'emscripten-version.txt')] + list(em.glob('*.py')):
            shutil.copyfile(source, local / source.name)
        repack(local, dest / 'emscripten.tar.xz')


def verify_native(dest):
    rows = (dest / 'SHA256SUMS').read_text().splitlines()
    expected = {'sources.tar.xz', 'sources-242.tar.xz', 'emscripten.tar.xz'} | {
        'downloads/' + n + '/' + (n + '.tar.xz' if n in ('CGAL', 'OpenEXR', 'Boost') else f)
        for n, f, _, _ in archives()}
    found = set()
    for row in rows:
        digest, name = row.split('  ', 1)
        require(name in expected and name not in found, 'Unexpected native input ' + name)
        file = dest / name
        require(not file.is_symlink() and sha(file) == digest, 'Corrupt archived input ' + name)
        found.add(name)
    require(found == expected, 'Missing archived source')
    require(sha(dest / 'sources-242.tar.xz') == LOCK['previousSources'], 'Wrong 2.4.2 source archive')
    return sorted(found) + ['SHA256SUMS']


def compatibility(dest):
    # Reuse the exact input from the preceding source release. Do not fetch
    # or reconstruct this from an unrelated checkout during a release build.
    candidates = [CACHE / 'sources-242.tar.xz']
    candidates.extend((CACHE / 'source-archives').glob('*/sources.tar.xz'))
    for src in candidates:
        if src.is_file() and not src.is_symlink() and sha(src) == LOCK['previousSources']:
            shutil.copyfile(src, dest / 'sources-242.tar.xz')
            return
    raise ValueError('Provide the 2.4.2 native source archive as described in engine/README.md')


def prepare():
    if NATIVE.is_dir():
        return NATIVE
    key = sha256()
    for name in ('BUILD-SOURCES.py', 'lock.json', 'engine-notices.txt', 'build.sh',
                 'snapmaker-wasm.patch', 'orcaxr.patch', 'u1-headless.patch', 'u1-project.patch'):
        key.update((HERE / name).read_bytes())
    dest = CACHE / 'source-archives' / key.hexdigest()
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=dest.parent) as tmp:
            root = Path(tmp) / 'native'
            root.mkdir()
            compatibility(root)
            with ThreadPoolExecutor(max_workers=3) as pool:
                tasks = [pool.submit(f, root) for f in (upstream, runtime)]
                tasks.extend(pool.submit(library, record, root) for record in archives())
                for future in tasks:
                    future.result()
            sums = ''.join(sha(f) + '  ' + f.relative_to(root).as_posix() + '\n'
                           for f in sorted(root.rglob('*')) if f.is_file())
            (root / 'SHA256SUMS').write_text(sums)
            verify_native(root)
            if not dest.exists():
                root.rename(dest)
    return dest


def source_zip():
    dest = prepare()
    files = ['engine/AGPL-3.0.txt', 'engine/NOTICE', 'engine/engine-notices.txt',
             'engine/lock.json', 'engine/BUILD-SOURCES.py', 'engine/package-source.mjs',
             'engine/package.mjs', 'engine/rebuild-standalone.sh', 'engine/build.sh',
             'engine/orcaxr.patch', 'engine/snapmaker-wasm.patch', 'engine/snapmaker-242.patch',
             'engine/BUILD-STANDALONE.md',
             'engine/u1-project.patch', 'engine/u1-headless.patch']
    pages = {'EXCHANGE.md', 'exchange.html', 'exchange.js', 'index.html', 'index.js',
             'style.css', 'icon.svg', 'icon128.png', 'worker.js', 'worker-214.js', 'worker-217.js', 'worker-218.js',
             'version.js', 'version-242.js',
             'profile.3mf', 'sw.js', 'boot.js', '_headers', '_redirects'}
    require({x.name for x in (HERE / 'standalone').iterdir()} == pages,
            'Check the standalone app source allowlist after adding or removing files')
    files.extend('engine/standalone/' + f for f in pages)
    require(sha(HERE / 'standalone/profile.3mf') == LOCK['profile'], 'Unexpected reference preset')
    require(set(LOCK['artifacts']) == {'slic3r.mjs', 'slic3r.wasm'}, 'Check the engine artifacts')
    for directory, key in [('artifacts', 'artifacts'), ('artifacts-217', 'compatibility'),
                           ('artifacts-218', 'u1Compatibility')]:
        require(set(LOCK[key]) == {'slic3r.mjs', 'slic3r.wasm'}, 'Check the engine artifacts')
        for f, digest in LOCK[key].items():
            require(sha(HERE / directory / f) == digest, 'Unexpected binary ' + f)
            files.append('engine/' + directory + '/' + f)
    sources = {f: HERE.parent / f for f in files}
    sources['BUILD-STANDALONE.md'] = HERE / 'BUILD-STANDALONE.md'
    sources.update({'native/' + f: dest / f for f in verify_native(dest)})
    OUT.mkdir(parents=True, exist_ok=True)
    target = OUT / 'source.zip'
    with TemporaryDirectory(dir=OUT) as tmp:
        result = Path(tmp) / 'source.zip'
        with ZipFile(result, 'w') as archive:
            for filename, path in sorted(sources.items()):
                require(path.is_file() and not path.is_symlink(), 'Missing or unsafe source ' + filename)
                info = ZipInfo(filename, EPOCH)
                info.create_system = 3
                info.external_attr = (0o100755 if path.suffix == '.sh' else 0o100644) << 16
                method = ZIP_STORED if filename.startswith('native/') else ZIP_DEFLATED
                archive.writestr(info, path.read_bytes(), compress_type=method)
        result.replace(target)
    print(f'{target.name}: {target.stat().st_size:,} bytes, SHA-256 {sha(target)}')


if __name__ == '__main__':
    if sys.argv[1:] == ['--prepare']:
        print(prepare())
    elif not sys.argv[1:]:
        source_zip()
    else:
        sys.exit('Use node engine/package-source.mjs [--prepare]')
