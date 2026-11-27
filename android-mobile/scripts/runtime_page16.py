"""Apply SHA-pinned ARM64 runtime updates to the base Termux distribution."""
import hashlib
import io
import os
from pathlib import Path, PurePosixPath
import platform
import re
import subprocess
import tarfile
import urllib.request


def fetch(cache, name, url, expected):
    file = cache / name
    if not file.is_file():
        with urllib.request.urlopen(url, timeout=60) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError('Download digest mismatch: ' + name)
        file.write_bytes(data)
    data = file.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError('Cached digest mismatch: ' + name)
    return data


def deb_payload(data):
    if not data.startswith(b'!<arch>\n'):
        raise ValueError('Expected a Debian archive')
    pos = 8
    while pos + 60 <= len(data):
        length = int(data[pos+48:pos+58])
        if data[pos:pos+16].rstrip().rstrip(b'/').startswith(b'data.tar'):
            return io.BytesIO(data[pos+60:pos+60+length])
        pos += 60 + length + length % 2
    raise ValueError('Missing package payload')


def apply_packages(source, links, cache, lock):
    cache.mkdir(parents=True, exist_ok=True)
    for package in lock['page16Packages']:
        data = fetch(cache, package['name']+'.deb', 'https://packages.termux.dev/apt/termux-main/'+package['path'], package['sha256'])
        with tarfile.open(fileobj=deb_payload(data)) as archive:
            for member in archive:
                name = member.name.removeprefix('./').removeprefix('data/data/com.termux/files/usr/')
                if not (name == 'bin/bash' or re.fullmatch(r'lib/lib[^/]+\.so(?:\.[\d.]+)?', name) or name.startswith('share/doc/'+package['name']+'/')):
                    continue
                if '..' in PurePosixPath(name).parts or PurePosixPath(name).is_absolute():
                    raise ValueError('Invalid runtime path')
                if member.issym():
                    links[name] = member.linkname
                elif member.isfile():
                    file = source / name
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_bytes(archive.extractfile(member).read())
                    links.pop(name, None)
    # The signed 0.3 package still uses 4 KiB segments. Rebuild the same BSD source.
    spawn = lock['spawnSource']
    base = 'https://raw.githubusercontent.com/termux/termux-packages/'+spawn['commit']+'/packages/libandroid-spawn/'
    for key, name in [('cpp','posix_spawn.cpp'), ('header','posix_spawn.h')]:
        fetch(cache, name, base+name, spawn[key])
    sdk = Path(os.environ.get('ANDROID_SDK_ROOT','D:/Codex/UserData/tools/android/sdk'))
    ndk = Path(os.environ.get('ANDROID_NDK_ROOT',sdk/'ndk'/spawn['ndk']))
    host_tag = {'Windows':'windows-x86_64', 'Darwin':'darwin-x86_64','Linux':'linux-x86_64'}[platform.system()]
    compiler = ndk/'toolchains/llvm/prebuilt'/host_tag/'bin'/('clang++.exe' if os.name=='nt' else 'clang++')
    subprocess.run([compiler,'--target=aarch64-linux-android29','-fPIC','-O2','-shared','-Wl,-z,max-page-size=16384',
                    '-Wl,-z,common-page-size=16384','-Wl,-soname,libandroid-spawn.so','-Wl,--build-id=sha1',
                    cache/'posix_spawn.cpp','-o',source/'lib/libandroid-spawn.so'],check=True)
