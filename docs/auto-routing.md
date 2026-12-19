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

1. A discussion can inspect files. Discussion and coding use the server’s `MAX_MODEL_CALLS` setting. The default of zero leaves the number of calls uncapped. If you set a positive limit, Discussion reserves the last call for its answer.
2. When coding starts, Studio examines the saved project and the latest request. A follow-up can refer to recent discussion in the same conversation. Only the coding request enters the workflow requirements.
3. If you ask for a new executable workflow, Studio normally makes the model write `main.nf` as its first tool call. This applies in Auto and Workflow mode. If you name a component, Studio can prepare its interface and copy the matching sources and dependencies before that call. Studio checks paths and hashes even when the project has no `params.json`. If a local file conflicts, Studio leaves it in place and allows the assistant to inspect the conflict first.
4. If you name only a library, several components may fit your request. Studio therefore shows the model a short list of candidate paths and up to three source previews. For a complete interface, the first draft can select the component by importing its exact path and name. Studio checks the saved import before copying the prepared files. A suggested path alone does not trigger a copy.
5. The controller checks the saved workflow and can return a finding for the assistant to investigate and correct. Check the source, calls and recorded outputs to see whether the workflow used the intended components. An unresolved import may still need a focused lookup.

An existing workflow can be inspected and edited without replacing it with a new first draft. Asking to import a component on its own does not require a new executable workflow. Auto and Workflow mode share the same source retrieval, file batching, response budget and session recovery settings. Studio uses the runtime, inputs and check settings of your project.

## Check the installation

```sh
node --import ./backend/test/test-environment.mjs --import tsx --test backend/test/studio-*.test.ts
```

The installed-model tests require the local classifier. The component staging tests also use the project’s Tree-sitter installation. Check the skipped test count when running on another machine.
