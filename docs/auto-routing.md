# Auto in Workflow Studio

“Can I use a step from our library?” asks for an explanation. “Create the workflow using that step” asks Studio to change the project. Auto decides which tools to give Pi for each message. You can also choose discussion or workflow development directly.

## Install the local classifier

For a source installation, run the following command from the project root using Python 3.11 with `venv`. Then restart the Studio API.

```sh
python3 scripts/install-studio-router.py
```

The installer downloads the tokenizer and quantized ONNX model from a [pinned MiniLM release](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/tree/1110a243fdf4706b3f48f1d95db1a4f5529b4d41). It checks their SHA-256 digests and creates a Python environment under `.runtime/auto-router`. For another location, pass `--directory` and set `STUDIO_ROUTER_DIR` to that directory when starting the API. Keep the installation outside all user projects. A host installation does not install the model in an API container.

The classifier runs on the CPU. It scores the current message locally. Studio uses recent user messages to resolve references such as “it” and replaces known library names with a generic description for scoring. Pi still receives the original message. The model that writes code or answers questions uses the configured model endpoint as before.

Auto applies rules for explicit commands and read-only restrictions first. For some remaining requests, the classifier estimates whether the user is asking for action. It uses a logistic regression trained on [125 short English examples](../scripts/route-examples.txt) with frozen MiniLM embeddings. The additional route requires an action, a target and a score of at least 0.58. Longer messages that exceed the classifier limits, low scores and inference failures leave the original routing decision in place. Set `STUDIO_ROUTER_DIR=off` to use only the rules and existing decision tree. A routing decision may be wrong. Choose discussion explicitly when the project must stay read-only.

## How Studio prepares the source

1. A discussion can inspect files. Studio limits these turns to 16 model calls or the configured lower limit. One model call can request several tools.
2. When coding starts, Studio examines the saved project and the latest request. A follow-up can refer to recent discussion in the same conversation. Only the coding request enters the workflow requirements.
3. For a new workflow, Studio can copy a uniquely identified component and its resolved dependencies before the first coding call. It checks hashes and paths, even when the project has no `params.json`. Conflicting files stop automatic copying.
4. If the user names only a library, Studio offers candidate paths so the assistant can inspect the declarations before writing. If the project already contains `main.nf`, the assistant can inspect and edit it. Check the resulting imports, calls and output records because copying a file alone does not establish that the workflow used it.

## Check the installation

```sh
node --import ./backend/test/test-environment.mjs --import tsx --test backend/test/studio-*.test.ts
```

The installed-model tests require the local classifier. The component staging tests also use the project’s Tree-sitter installation. Check the skipped test count when running on another machine.
