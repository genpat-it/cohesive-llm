"""Install a local CPU classifier in a directory owned by the Studio operator."""
import argparse
from hashlib import sha256
from pathlib import Path
import subprocess
import sys
import tempfile
import urllib.request
import venv

PIN = "1110a243fdf4706b3f48f1d95db1a4f5529b4d41"
BASE = f"https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/{PIN}/"
FILES = {
    "tokenizer.json": "be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037",
    "onnx/model_quint8_avx2.onnx": "b941bf19f1f1283680f449fa6a7336bb5600bdcd5f84d10ddc5cd72218a0fd21",
}
ROOT = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--directory", type=Path, default=ROOT / ".runtime/auto-router")
parser.add_argument("--offline-files", type=Path, help="Local copy of the pinned tokenizer.json and model_quint8_avx2.onnx")
args = parser.parse_args()
target = args.directory.resolve()
target.mkdir(parents=True, exist_ok=True)
for path, digest in FILES.items():
    out = target / Path(path).name
    if out.exists() and sha256(out.read_bytes()).hexdigest() == digest:
        continue
    if args.offline_files:
        data = (args.offline_files / out.name).read_bytes()
    else:
        with urllib.request.urlopen(BASE + path, timeout=90) as response:
            data = response.read(25_000_000)
    if sha256(data).hexdigest() != digest:
        raise SystemExit(f"Unexpected digest for {out.name}")
    with tempfile.NamedTemporaryFile(dir=target, delete=False) as f:
        f.write(data)
    Path(f.name).replace(out)
venv.EnvBuilder(with_pip=True).create(target / "venv")
python = target / "venv/bin/python"
subprocess.run([python, "-m", "pip", "install", "--only-binary=:all:", "--disable-pip-version-check",
                "onnxruntime==1.19.2", "numpy==1.26.4", "tokenizers==0.22.2"], check=True)
subprocess.run([python, "-I", ROOT / "scripts/studio-router.py", target],
               input='{"id":1,"text":"Please build a workflow."}\n', text=True, check=True)
print("Local classifier installed in", target)
