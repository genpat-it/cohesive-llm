#!/usr/bin/env python3
"""Install the pinned Graphify core without CLI hooks or global packages."""
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
PIN = json.loads((ROOT / 'environments/nextflow-graph.json').read_text())
destination = ROOT / PIN['defaultPaths']['checkout']
dependencies = ROOT / PIN['defaultPaths']['dependencies']
python = ROOT / PIN['defaultPaths']['python']
if not python.is_file():
    raise SystemExit('Install the Nextflow parser environment first: scripts/install-parser.py')

def verified():
    return all((destination / name).is_file() and hashlib.sha256((destination / name).read_bytes()).hexdigest() == expected for name, expected in [('graphify/build.py', PIN['graphify']['buildSha256']), ('graphify/serve.py', PIN['graphify']['querySha256'])])

if not verified():
    if destination.exists():
        raise SystemExit('Existing Graphify checkout differs from the pin; preserve it before choosing another directory.')
    url = 'https://codeload.github.com/Graphify-Labs/graphify/tar.gz/' + PIN['graphify']['commit']
    with urllib.request.urlopen(url, timeout=60) as response:
        archive = response.read(100_000_001)
    if len(archive) > 100_000_000:
        raise SystemExit('Graphify archive exceeds the installation bound')
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent) as scratch:
        stage = Path(scratch) / 'checkout'; stage.mkdir()
        total = 0
        with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as source:
            for member in source:
                path = Path(*Path(member.name).parts[1:])
                if path.is_absolute() or '..' in path.parts or member.issym() or member.islnk():
                    raise SystemExit('Unsafe upstream archive entry')
                if member.isfile():
                    if not path.parts or (path.parts[0] != 'graphify' and str(path) not in {'LICENSE','NOTICE','pyproject.toml'}):
                        continue
                    total += member.size
                    if member.size > 10_000_000 or total > 100_000_000:
                        raise SystemExit('Graphify core exceeds the installation bound')
                    target = stage / path; target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(source.extractfile(member).read())
        shutil.move(stage, destination)
    if not verified():
        raise SystemExit('Downloaded Graphify code failed its pinned hashes')

dependencies.mkdir(parents=True, exist_ok=True)
env = {**os.environ, 'PYTHONPATH': str(dependencies)}
check = subprocess.run([str(python), '-c', "import importlib.metadata; assert importlib.metadata.version('networkx') == '3.4.2'"], env=env, capture_output=True)
if check.returncode:
    subprocess.run([str(python), '-m', 'pip', 'install', '--no-deps', '--target', str(dependencies), 'networkx==3.4.2'], check=True)
print('Ready: pinned Graphify core and NetworkX; no global hooks or packages installed.')
