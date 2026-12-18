"""Offline MiniLM encoder and logistic regression head. JSON lines over local pipes."""
from pathlib import Path
import json
import math
import os
import sys

os.environ["TOKENIZERS_PARALLELISM"] = "false"
os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np
import onnxruntime as rt
from tokenizers import Tokenizer

root = Path(sys.argv[1])
options = rt.SessionOptions()
options.intra_op_num_threads = 2
options.inter_op_num_threads = 1
model = rt.InferenceSession(str(root / "model_quint8_avx2.onnx"), sess_options=options,
                            providers=["CPUExecutionProvider"])
tokenizer = Tokenizer.from_file(str(root / "tokenizer.json"))
tokenizer.no_padding()
tokenizer.no_truncation()
head = Path(__file__).with_name("studio-router-head.json")


def encode(text):
    item = tokenizer.encode(text.lower())
    if not 2 < len(item.ids) <= 256:
        return None  # Do not silently drop a restriction at the end of a message.
    arrays = {"input_ids": item.ids, "token_type_ids": item.type_ids,
              "attention_mask": item.attention_mask}
    inputs = {k.name: np.array([arrays[k.name]], dtype=np.int64) for k in model.get_inputs()}
    vector = model.run(None, inputs)[0][0].mean(axis=0)
    return vector / np.linalg.norm(vector)


if "--train" in sys.argv:
    # Development only. scikit-learn 1.8.0 is not a server dependency.
    from sklearn.linear_model import LogisticRegression
    rows = [s for s in head.with_name("route-examples.txt").read_text().splitlines()
            if s.startswith(("+ ", "- "))]
    clf = LogisticRegression(C=8, max_iter=500, random_state=0)
    clf.fit(np.stack([encode(s[2:].strip()) for s in rows]), [int(s[0] == "+") for s in rows])
    head.write_text(json.dumps({"coef": clf.coef_[0].tolist(), "bias": float(clf.intercept_[0])}) + "\n")
else:
    weights = json.loads(head.read_text())
    for line in sys.stdin:
        request = json.loads(line)
        vector = encode(request["text"])
        score = None if vector is None else 1 / (1 + math.exp(-(vector @ weights["coef"] + weights["bias"])))
        print(json.dumps({"id": request["id"], "score": score}, allow_nan=False), flush=True)
