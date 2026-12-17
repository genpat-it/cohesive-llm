#!/usr/bin/env python3
"""Install release-pinned language tools into v2/.tools; never modify global tools."""
import argparse, hashlib, json, pathlib, shutil, tarfile, urllib.request, urllib.error, tempfile
from install_nextflow_docs import install as install_documentation

ROOT = pathlib.Path(__file__).resolve().parents[1]
DEST = ROOT / '.tools'
def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent':'izs-agent-v2'}), timeout=120) as response:
        return response.read()
def asset(repo, tag, predicate):
    release = json.loads(get(f'https://api.github.com/repos/{repo}/releases/tags/{tag}'))
    matches = [a for a in release['assets'] if predicate(a['name'])]
    if len(matches) != 1:
        raise RuntimeError(f'Ambiguous release assets for {repo} {tag}: {[a["name"] for a in release["assets"]]}')
    return matches[0]['browser_download_url']
def main():
    parser=argparse.ArgumentParser();parser.add_argument('--nextflow', action='append');parser.add_argument('--skip-lsp',action='store_true');parser.add_argument('--skip-nf-test',action='store_true');args=parser.parse_args()
    DEST.mkdir(exist_ok=True);manifest=json.loads((DEST/'tools.json').read_text()) if (DEST/'tools.json').exists() else {}
    for version in args.nextflow or ['26.04.6','26.10.5']:
        install_documentation(version)
        installed=pathlib.Path.home()/f'.nextflow/framework/{version}/nextflow-{version}-one.jar'
        target=DEST/f'nextflow-{version}.jar' if installed.exists() else DEST/f'nextflow-{version}-dist'
        url=f'https://github.com/nextflow-io/nextflow/releases/download/v{version}/nextflow-{version}-dist'
        if not target.exists():
            if installed.exists():shutil.copyfile(installed,target)
            else:target.write_bytes(get(url))
        target.chmod(0o755);manifest[target.name]={'version':version,'source':url,'sha256':hashlib.sha256(target.read_bytes()).hexdigest()};print('Ready:',target.name,flush=True)
        docs=DEST/'nextflow-docs'/version;docs.mkdir(parents=True,exist_ok=True)
        path=docs/'workflow.md';url=f'https://raw.githubusercontent.com/nextflow-io/nextflow/v{version}/docs/workflow.md'
        if not path.exists():
            try:content=get(url)
            except urllib.error.HTTPError as error:
                if error.code!=404:raise
                url=url+'x';content=get(url)
            path.write_bytes(content)
        elif (docs/'manifest.json').exists():
            existing=json.loads((docs/'manifest.json').read_text());url=existing.get('source',existing.get('url',url))
        metadata={'version':version,'source':url,'sha256':hashlib.sha256(path.read_bytes()).hexdigest()}
        (docs/'manifest.json').write_text(json.dumps(metadata,indent=2)+'\n');manifest[f'nextflow-docs/{version}/workflow.md']=metadata
        for topic,paths in {
            'process':['process.md','process.mdx'],
            'operators':['reference/operator.md','reference/operator.mdx'],
            'channels':['reference/channel.md','reference/stdlib-namespaces/channel.md','reference/stdlib-namespaces/channel.mdx'],
        }.items():
            target_doc=docs/(topic+'.md');meta_path=docs/(topic+'-manifest.json')
            if target_doc.exists() and meta_path.exists():doc_meta=json.loads(meta_path.read_text())
            else:
                for source_path in paths:
                    doc_url=f'https://raw.githubusercontent.com/nextflow-io/nextflow/v{version}/docs/{source_path}'
                    try:content=get(doc_url);break
                    except urllib.error.HTTPError as error:
                        if error.code!=404:raise
                else:raise RuntimeError(f'Missing official {topic} documentation for {version}')
                target_doc.write_bytes(content)
                doc_meta={'version':version,'source':doc_url,'sha256':hashlib.sha256(content).hexdigest()}
                meta_path.write_text(json.dumps(doc_meta,indent=2)+'\n')
            manifest[f'nextflow-docs/{version}/{topic}.md']=doc_meta
    if not args.skip_lsp:
        target=DEST/'language-server-26.10.2.jar';url=asset('nextflow-io/language-server','v26.10.2',lambda n:n.endswith('.jar'))
        if not target.exists():target.write_bytes(get(url))
        manifest[target.name]={'version':'26.10.2','source':url,'sha256':hashlib.sha256(target.read_bytes()).hexdigest()};print('Ready:',target.name,flush=True)
    if not args.skip_nf_test:
        target=DEST/'nf-test';url=asset('askimed/nf-test','v0.9.5',lambda n:n.endswith('.tar.gz'))
        if not target.exists():
            with tempfile.TemporaryDirectory() as tmp:
                archive=pathlib.Path(tmp)/'nf-test.tar.gz';archive.write_bytes(get(url))
                with tarfile.open(archive) as tf:
                    for item in tf.getmembers():
                        path=pathlib.PurePosixPath(item.name)
                        if path.is_absolute() or '..' in path.parts or item.issym() or item.islnk():raise RuntimeError('Unsafe tool archive')
                    tf.extractall(pathlib.Path(tmp)/'extracted')
                extracted=pathlib.Path(tmp)/'extracted'
                for file in extracted.rglob('*'):
                    if file.is_file():
                        dest=DEST/file.relative_to(extracted);dest.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(file,dest)
        target.chmod(0o755);manifest['nf-test']={'version':'0.9.5','source':url,'sha256':hashlib.sha256(target.read_bytes()).hexdigest()};print('Ready: nf-test',flush=True)
    (DEST/'tools.json').write_text(json.dumps(manifest,indent=2)+'\n')
if __name__=='__main__':main()
