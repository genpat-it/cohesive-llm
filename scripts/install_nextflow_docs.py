#!/usr/bin/env python3
"""Materialize all official release documentation as a hashed, local text corpus."""
import argparse, hashlib, io, json, pathlib, tarfile, urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
PINS = json.loads((ROOT / 'environments/nextflow-docs.json').read_text())

def install(version):
    revision = PINS['releases'][version]
    destination = ROOT / '.tools/nextflow-docs' / version
    manifest_path = destination / 'corpus-manifest.json'
    if manifest_path.exists():
        old = json.loads(manifest_path.read_text())
        if old.get('revision') == revision and old.get('corpusSchema') == 2 and all(
            (destination / 'corpus' / item['path']).is_file() and
            hashlib.sha256((destination / 'corpus' / item['path']).read_bytes()).hexdigest() == item['sha256']
            for item in old['documents']
        ):
            print(f"Ready: Nextflow {version}, {len(old['documents'])} documentation files", flush=True)
            return old
    url = f'https://codeload.github.com/nextflow-io/nextflow/tar.gz/{revision}'
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'izs-agent-v2'}), timeout=120) as response:
        archive = response.read(100_000_001)
    if len(archive) > 100_000_000:
        raise RuntimeError('Unexpectedly large documentation source archive')
    documents, total = [], 0
    with tarfile.open(fileobj=io.BytesIO(archive), mode='r:gz') as source:
        for member in source:
            path = pathlib.PurePosixPath(member.name)
            if not member.isfile() or len(path.parts) < 3 or path.parts[1] != 'docs':
                continue
            relative = pathlib.PurePosixPath(*path.parts[2:])
            if relative.suffix not in {'.md', '.mdx', '.rst'} and not (
                relative.parts and relative.parts[0] == 'snippets' and relative.suffix in {'.nf', '.out'}
            ):
                continue
            if relative.is_absolute() or '..' in relative.parts or member.size > 2_000_000:
                raise RuntimeError('Invalid documentation archive entry')
            total += member.size
            if total > 50_000_000:
                raise RuntimeError('Unexpectedly large documentation corpus')
            content = source.extractfile(member).read()
            text = content.decode('utf-8')
            target = destination / 'corpus' / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
            title = next((line.lstrip('#').strip() for line in text.splitlines() if line.startswith('# ')), relative.stem)
            documents.append({'path': str(relative), 'title': title, 'sha256': hashlib.sha256(content).hexdigest(),
                              'lines': len(text.split('\n')), 'bytes': len(content),
                              'source': f'https://github.com/nextflow-io/nextflow/blob/{revision}/docs/{relative}'})
    if not documents:
        raise RuntimeError('Official archive contained no documentation')
    manifest = {'corpusSchema': 2, 'version': version, 'revision': revision, 'repository': PINS['repository'], 'archive': url,
                'archiveSha256': hashlib.sha256(archive).hexdigest(), 'bytes': total,
                'scope': 'Every Markdown, MDX and reStructuredText file plus executable .nf/.out examples under docs/snippets in the pinned release',
                'documents': sorted(documents, key=lambda item: item['path'])}
    manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')
    print(f'Ready: Nextflow {version}, {len(documents)} documentation files, {total} bytes', flush=True)
    return manifest

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--nextflow', action='append', choices=list(PINS['releases']))
    arguments = parser.parse_args()
    for selected in arguments.nextflow or PINS['releases']:
        install(selected)
