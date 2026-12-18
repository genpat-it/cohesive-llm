# Cohesive LLM v2 — Nextflow Workflow Studio

[![License: MIT](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-24-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white)](https://docs.docker.com/compose/)

Cohesive LLM is a self-hosted workspace for discussing, building, and checking Nextflow DSL2 workflows. Import a project from a ZIP file or a public Git repository, or start with an empty project.

> [!TIP]
> Connect any model served through an OpenAI-compatible Chat Completions endpoint with streaming tool calls. We use **Qwen4-35B-A3B**. See the [Qwen4 setup on an L40S](docs/qwen4.md) to reproduce our deployment.

---

## Using Studio

[Step-by-step usage guide](docs/USAGE.md) · [Screenshot gallery](docs/screenshots/README.md) · [Video chapters](docs/demo/README.md)

**Watch the live walkthrough (3 min 28 s)**


https://github.com/user-attachments/assets/044a5883-c64e-42a0-8e2a-f46875123cd4



[Open the full video](docs/demo/studio-walkthrough.mp4?raw=true)

Follow a real paired-end preprocessing workflow using public *Staphylococcus aureus* read subsets from two sequencing runs. Studio generates the Nextflow source, executes the local fastp and FastQC tools, and lets the scientist follow each accession through its preprocessing and report branches.

**Split view** — chat, saved Nextflow code and the workflow diagram in one workspace. Selecting the review filter highlights the corresponding line in `main.nf`.

[![Split view with the review filter selected in both source code and the workflow diagram](docs/screenshots/preprocessing/39-split-code-diagram.png)](docs/screenshots/preprocessing/39-split-code-diagram.png)

**Code tab** — browse project files and edit the saved workflow.

[![Code tab with the source, project files and conversation](docs/screenshots/preprocessing/38-code-tab.png)](docs/screenshots/preprocessing/38-code-tab.png)

[Full preprocessing diagram](docs/screenshots/preprocessing/34-full-preprocessing-diagram.png) · [Enlarge the workflow graph](docs/screenshots/preprocessing/graph-detail.png)

| Inspect observed sample outputs | Review a visual edit before applying |
| --- | --- |
| [![Captured records for the selected accession](docs/screenshots/preprocessing/35-full-sample-evidence.png)](docs/screenshots/preprocessing/35-full-sample-evidence.png) | [![Reviewing the proposed change to the selected accession](docs/screenshots/preprocessing/13-review-draft.png)](docs/screenshots/preprocessing/13-review-draft.png) |

[![A real FastQC report produced by the saved workflow](docs/screenshots/preprocessing/32-fastqc-report.png)](docs/screenshots/preprocessing/32-fastqc-report.png)

[Open the reproducible preprocessing example](examples/paired-read-preparation/README.md). The live recording follows the conversation, first draft, correction, diagram inspection, follow-up, visual edit, native run and actual output reports.

---

## Benchmark scores and speed

We evaluated Qwen4 on 313 cases with 396 planned requests per run. Each case is assigned a primary task category in the final combined scorecard.

| Primary task category | Cases | Run 1 | Run 2 | Passed in both |
| --- | ---: | ---: | ---: | ---: |
| Component wiring or workflow interface | 85 | 67 (78.8%) | 65 (76.5%) | 63 (74.1%) |
| Order, selection by arrival, or batch boundaries | 62 | 48 (77.4%) | 44 (71.0%) | 44 (71.0%) |
| Tuple shape or projected views | 43 | 37 (86.0%) | 33 (76.7%) | 33 (76.7%) |
| Match or group records by key | 40 | 30 (75.0%) | 26 (65.0%) | 26 (65.0%) |
| Parse records or serialize an artifact | 28 | 24 (85.7%) | 20 (71.4%) | 20 (71.4%) |
| File ownership, mates, or producer scope | 24 | 22 (91.7%) | 21 (87.5%) | 21 (87.5%) |
| Selection, routing, or membership | 16 | 16 (100.0%) | 16 (100.0%) | 16 (100.0%) |
| Exact-source reuse | 15 | 15 (100.0%) | 15 (100.0%) | 15 (100.0%) |
| **All cases** | **313** | **259 (82.7%)** | **240 (76.7%)** | **238 (76.0%)** |

[![Pass rate by primary workflow task](docs/benchmark/figures/workflow-categories.png)](docs/benchmark/README.md#task-categories)

Matching or grouping records by key was the most difficult category in both histories, with 26 of 40 cases passing twice.

| Time in seconds (median / mean) | Run 1 | Run 2 |
| --- | ---: | ---: |
| First saved draft | 13.0 / 22.2 | 18.0 / 25.7 |
| First successful execution | 61.0 / 100.8 | 55.6 / 113.4 |
| Completed passing build | 147.1 / 196.1 | 124.9 / 206.7 |
| Workflow edit | 104.4 / 152.3 | 82.0 / 121.2 |

[![Time to a saved draft, successful execution and accepted submission](docs/benchmark/figures/workflow-time.png)](docs/benchmark/README.md#speed)

### Refusal of unsupported requests

Both Qwen4 configurations passed **30 of 38 cases (78.95%)**, with 23 shared passes and 14 changed verdicts.

| Measure | Run without GraphRAG | Run with GraphRAG |
| --- | ---: | ---: |
| Model calls | 426 | 193 |
| Mean model calls per request | 11.21 | 5.08 |
| Median model calls per request | 9.5 | 4 |
| Tool calls | 585 | 220 |
| Tool calls flagged as errors | 146 | 6 |
| Input tokens | 1,412,922 | 847,550 |
| Total worker time | 895.3 s | 766.4 s |
| Median worker time per request | 20.1 s | 19.2 s |

[![Computational cost reduction across the same 38 refusal cases](docs/benchmark/figures/refusal-computational-cost.png)](docs/benchmark/README.md#scientific-refusal)

The run with GraphRAG used fewer model calls in 32 of 38 requests. In 25 cases it also finished faster, and in seven it used fewer calls while taking longer. The evaluated configurations differed beyond retrieval.

The benchmark uses selected final histories, with synthetic fixtures and tool substitutes. Timings are conditional on reaching the measured stage. See the [complete scores and timing files](docs/benchmark/README.md) for creation and editing results, category counts, repair analysis and the full paired refusal comparison.

---

## 1. System Overview & Key Capabilities

- **Chat.** Auto selects read-only discussion for questions and workflow tools for requests to create, edit, or run code. You can also choose the mode yourself.
- **Workflow editor.** Expand a subworkflow, select a connection to find its source, or change a supported setting. Review the code change before applying it.
- **Run and Verify.** Run executes the saved workflow and shows the logs. Verify also checks supported output requirements and reports findings and unverified items. A finding during chat can prompt the assistant to edit and check again.
- **Source reuse.** Work with your own Nextflow projects. Install the [IZS library](https://github.com/genpat-it/cohesive-ngsmanager) separately if you want to look up its components.

## 2. Architecture

Auto selects the tools available for each message. Both paths use the configured model through Pi. For local installations, a [small CPU model](docs/auto-routing.md) helps Auto recognize follow-up requests. Studio prepares the requested components when coding starts. The figure shows the self-hosted setup from the PipaBio paper.

![Automatic selection of read-only discussion and workflow tools in Studio](docs/figures/auto-routing.png)

Saved edits appear in the editor and workflow view. The scientist can run or verify the project from the workspace. The second figure shows where the assistant can act on a finding during chat.

![Workflow Studio architecture showing the saved workflow, editor, Nextflow checks, and repair loop](docs/figures/workflow-studio.png)

## 3. Repository Layout

```text
cohesive-llm/
├── backend/       API, SQLite storage, and the Pi worker
├── frontend/      Chat, code, diagrams, and checks
├── shared/        Types shared by the API and frontend
├── deploy/        Nginx configuration
├── scripts/       Tool and source library installers
├── environments/  Nextflow, parser, and graph dependency pins
├── examples/      Sample project for trying Studio
├── docs/          Model setup and paper figures
└── compose.yaml   API, frontend, and worker images
```

## 4. Quickstart & Local Setup

### Step 1 — Clone the v2 branch

```sh
git clone --branch v2 https://github.com/genpat-it/cohesive-llm.git
cd cohesive-llm
```

### Step 2 — Configure the model

Use these settings in `.env` for native development or in the Docker deployment file below.

| Setting | Value |
| --- | --- |
| `LLM_BASE_URL` | OpenAI-compatible API base URL, usually ending in `/v1` |
| `LLM_MODEL` | Model ID or alias served by the endpoint |
| `LLM_API_KEY` | Endpoint key, or `local` for an unauthenticated local server |
| `LLM_CONTEXT_TOKENS`, `LLM_OUTPUT_TOKENS` | Context window and response limit supported by the endpoint |

`LLM_REQUEST_PROFILE=auto` uses Qwen settings for recognized Qwen IDs and standard Chat Completions for other IDs. Choose `openai` to explicitly use standard requests or `qwen4` for Qwen4 served under a custom alias. Use `LLM_TOKEN_LIMIT_FIELD` if the server specifically needs `max_tokens` or `max_completion_tokens`.

We connect to `qwen4-35b-a3b-w4a16` at `http://127.0.0.1:18005/v1`. The [Qwen4 guide](docs/qwen4.md) covers the GPU setup, port forwarding, and endpoint check.

### Step 3 — Start with Docker

Install Docker Engine and Docker Compose. Create a runtime directory and a source library directory on the Docker host. From the repository root, create a local deployment file.

```sh
mkdir -p .runtime/hosted data/public
cat > .env.deploy <<EOF_CONFIG
IZS_HOST_RUNTIME=$PWD/.runtime/hosted
IZS_HOST_SOURCES=$PWD/data/public
COOKIE_SECURE=false
LLM_BASE_URL=http://host.docker.internal:18005/v1
LLM_MODEL=qwen4-35b-a3b-w4a16
EOF_CONFIG
```

Use a model URL the worker container can reach. If the model has its own Docker network, set `WORKER_NETWORK` to that network and use the server name on it. If you change `STUDIO_PORT`, update `FRONTEND_ORIGINS` to match the browser URL.

```sh
docker compose --env-file .env.deploy --profile build build worker
docker compose --env-file .env.deploy up -d --build api frontend
read -r -s STUDIO_PASSWORD
printf '%s\n' "$STUDIO_PASSWORD" | docker compose --env-file .env.deploy exec -T api npm run admin -- --username scientist
unset STUDIO_PASSWORD
```

Use a password of at least 12 characters. Open **http://127.0.0.1:8088** and sign in. The frontend proxies API calls on the same origin. For access outside the host, use an HTTPS reverse proxy, set `FRONTEND_ORIGINS` to the public frontend origin, and set `COOKIE_SECURE=true`.

### Step 4 — Start from source for development

Install Node.js 24+, Python 3.11 or 3.12 with `venv`, Java 21+, Git, and ripgrep.

```sh
npm ci --ignore-scripts
cp .env.example .env
mkdir -p data/public
python3 scripts/install-tools.py
python3 scripts/install-parser.py
python3 scripts/install_nextflow_graph.py
python3 scripts/install-studio-router.py
npm run dev:demo
```

In a second terminal, run `npm run dev`. Open **http://127.0.0.1:5173** and sign in to the local demo with **admin / admin**. Demo projects are saved in `.runtime/demo`.

### Step 5 — Open a workflow

Follow the [video and usage guide](docs/USAGE.md) using the paired-end preprocessing example with two public *Staphylococcus aureus* sequencing runs. From the repository root, create a ZIP of its inputs.

```sh
cd examples/paired-read-preparation
zip -r paired-reads-input.zip samples.csv read_sources.json reads
```

Create a project and import the ZIP. Choose **Auto** to discuss the reads and then ask the assistant to build the workflow. Choose **Project tools** and use Nextflow 26.04.6 with **Legacy DSL2 libraries** in Checks. The worker needs fastp and FastQC for this example.

- Open **Code** to read or edit the source. On screens of at least 1360 pixels, choose **Split** to see it alongside the workflow.
- Expand `SAMPLE_QC` in **Workflow**. Select a step to see its source. Use **Locate** from the code to find a corresponding step. Drag the dividers to resize the panes.
- In **Edit draft**, open **Inputs**, select `review_sample`, review the proposed source, check the draft and apply it. **Undo** restores the previous source.
- **Run workflow** executes the saved project. **Verify saved workflow** checks the saved revision and displays the findings in **Checks**.

The diagram follows saved source, so save edits in Code before applying a visual change or verifying. For a smaller metadata example, import [sample-runs](examples/sample-runs).

Run `bash scripts/install-izs-sources.sh` if you want to make the pinned IZS modules available for source lookup.

## 5. Running Automated Verification & Tests

Run `node --import tsx --test frontend/test/workspace-layout.test.ts` from the repository root to check pane sizes, source navigation and diagram placement. These tests run without a model server.

Some source checks use the pinned IZS library.

```sh
bash scripts/install-izs-sources.sh
npm test
npm run build
```

The app tests cover login, project editing, model requests, diagrams, and verification. Model tests use fixture responses. To check a new model server, ask Studio to read a file in a sample project and return a value from it.

## 6. Credits & Collaboration

Cohesive LLM began as an [EDISS](https://www.master-ediss.eu/) research project in collaboration with IZS Teramo. The original collaboration includes [Martinus Grady Naftali](https://github.com/mgradyn), [Zeynal Mardanli](https://github.com/Lshiroc), and [Ligan Cai](https://github.com/Tsailgan). The architecture figures are from the PipaBio manuscript.

[MIT license](LICENSE)
