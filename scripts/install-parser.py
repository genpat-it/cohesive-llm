#!/usr/bin/env python3
"""Build the pinned official CST parser in v2 only; native Nextflow stays authoritative."""
import json,os,pathlib,subprocess,sys
ROOT=pathlib.Path(__file__).resolve().parents[1]
pin=json.loads((ROOT/'environments/nextflow-parser.json').read_text())
source=ROOT/'.tools/tree-sitter-nextflow';environment=ROOT/'.tools/tree-sitter-python'
def run(args):subprocess.run([str(a) for a in args],cwd=ROOT,check=True)
if not source.exists():
    run(['git','clone','--no-checkout',pin['repository'],source])
    run(['git','-C',source,'checkout','--detach',pin['commit']])
actual=subprocess.check_output(['git','-C',str(source),'rev-parse','HEAD'],text=True).strip()
if actual!=pin['commit']:raise RuntimeError('Parser checkout differs from the pinned commit; preserve it and choose the pinned source before installing.')
if not environment.exists():run([sys.executable,'-m','venv',environment])
os.environ['PIP_CACHE_DIR']=str(ROOT/'.tools/pip-cache')
run([environment/'bin/python','-m','pip','install',pin['pythonRuntime'],source])
print('Ready: official Nextflow tree-sitter parser',pin['commit'])
