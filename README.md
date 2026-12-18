# Cohesive LLM v2 — Nextflow Workflow Studio

[![License: MIT](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-24-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white)](https://docs.docker.com/compose/)

Cohesive LLM is a self-hosted workspace for discussing, building, and checking Nextflow DSL2 workflows. Import a project from a ZIP file or a public Git repository, or start with an empty project.

> [!TIP]
> Connect any model served through an OpenAI-compatible Chat Completions endpoint with streaming tool calls. We use **Qwen4-35B-A3B**. See the [Qwen4 setup on an L40S](docs/qwen4.md) to reproduce our deployment.

---

## Using Studio

[Step-by-step usage guide](docs/USAGE.md) · [Screenshot gallery](docs/screenshots/README.md) · [Live video walkthrough (3 min 28 s)](docs/demo/README.md)

Follow a real paired-end preprocessing workflow using public *Staphylococcus aureus* read subsets from two sequencing runs. Studio generates the Nextflow source, executes the local fastp and FastQC tools, and lets the scientist follow each accession through its preprocessing and report branches.

[![Full preprocessing graph showing raw QC, trimming, trimmed QC and sample review](docs/screenshots/preprocessing/34-full-preprocessing-diagram.png)](docs/screenshots/preprocessing/34-full-preprocessing-diagram.png)

[Enlarge the workflow graph](docs/screenshots/preprocessing/graph-detail.png)

| Inspect observed sample outputs | Review a visual edit before applying |
| --- | --- |
| [![Captured records for the selected accession](docs/screenshots/preprocessing/35-full-sample-evidence.png)](docs/screenshots/preprocessing/35-full-sample-evidence.png) | [![Reviewing the proposed change to the selected accession](docs/screenshots/preprocessing/13-review-draft.png)](docs/screenshots/preprocessing/13-review-draft.png) |

[![A real FastQC report produced by the saved workflow](docs/screenshots/preprocessing/32-fastqc-report.png)](docs/screenshots/preprocessing/32-fastqc-report.png)

[Open the reproducible preprocessing example](examples/paired-read-preparation/README.md). The live recording follows the conversation, first draft, correction, diagram inspection, follow-up, visual edit, native run and actual output reports.

---

## Benchmark scores and speed

We evaluated Qwen4 on 313 cases with 396 planned requests per run. These are the final combined records from two runs, including workflow creation, editing and exact source delivery.

| Measure | Run 1 | Run 2 | Passed in both |
| --- | ---: | ---: | ---: |
| **All 313 cases** | **259/313 (82.7%)** | **240/313 (76.7%)** | **238/313 (76.0%)** |
| Workflow creation | 179/224 (79.9%) | 165/224 (73.7%) | 164/224 (73.2%) |
| Creation and edits | 65/74 (87.8%) | 60/74 (81.1%) | 59/74 (79.7%) |
| Exact source delivery | 15/15 | 15/15 | 15/15 |
| Workflows with changed-input checks | 226/298 (75.8%) | 201/298 (67.4%) | 198/298 (66.4%) |

[![Workflow success under progressively stronger evaluation criteria](docs/benchmark/figures/success-criteria.png)](docs/benchmark/README.md#workflow-delivery)

| Time in seconds (median / mean) | Run 1 | Run 2 |
| --- | ---: | ---: |
| First saved draft | 13.0 / 22.2 | 18.0 / 25.7 |
| First successful execution | 61.0 / 100.8 | 55.6 / 113.4 |
| Completed passing build | 147.1 / 196.1 | 124.9 / 206.7 |
| Workflow edit | 104.4 / 152.3 | 82.0 / 121.2 |

[![Time to a saved draft, successful execution and accepted submission](docs/benchmark/figures/workflow-time.png)](docs/benchmark/README.md#speed)

On the separate 38-case refusal benchmark, both Qwen4 configurations passed 30 requests (78.95%). Median worker time was 20.1 s without GraphRAG and 19.2 s with GraphRAG.

The results use selected final histories from the evaluated configurations, with synthetic fixtures and tool substitutes. Timings are conditional on reaching the measured stage. See the [benchmark results](docs/benchmark/README.md) for all scores, denominators, timing distributions and repair analysis.

---

## 1. System Overview & Key Capabilities

- **Chat.** Auto selects read-only discussion for questions and workflow tools for requests to create, edit, or run code. You can also choose the mode yourself.
- **Workflow editor.** Expand a subworkflow, select a connection to find its source, or change a supported setting. Review the code change before applying it.
- **Run and Verify.** Run executes the saved workflow and shows the logs. Verify also checks supported output requirements and reports findings and unverified items. A finding during chat can prompt the assistant to edit and check again.
- **Source reuse.** Work with your own Nextflow projects. Install the [IZS library](https://github.com/genpat-it/cohesive-ngsmanager) separately if you want to look up its components.

## 2. Architecture

Auto selects the tools available for each message. Both paths use the configured model through Pi. The figure shows the self-hosted setup from the PipaBio paper.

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
npm run dev:demo
```

In a second terminal, run `npm run dev`. Open **http://127.0.0.1:5173** and sign in to the local demo with **admin / admin**. Demo projects are saved in `.runtime/demo`.

### Step 5 — Open a workflow

Zip the contents of `examples/sample-runs` and import them in Studio. In **Workflow**, expand `GROUP_RUNS` to see how three input rows are grouped under two samples.

- **Run workflow** shows both samples in the full report and one in the review list.
- In the visual editor, use **Inputs** to change the minimum from two runs to one. Review and apply the change. The review list now includes both samples. Undo restores the previous setting.
- **Verify current workflow** opens the execution and output findings in **Checks**.

Run `bash scripts/install-izs-sources.sh` if you want to make the pinned IZS modules available for source lookup.

## 5. Running Automated Verification & Tests

Some source checks use the pinned IZS library.

```sh
bash scripts/install-izs-sources.sh
npm test
npm run build
```

The app tests cover login, project editing, model requests, diagrams, and verification. Model tests use fixture responses. To check a new model server, ask Studio to read a file in a sample project and return a value from it.

## 6. Credits & Collaboration

Cohesive LLM began as an [EDISS](https://www.master-ediss.eu/) thesis research project in collaboration with IZS Teramo. The original collaboration includes [Martinus Grady Naftali](https://github.com/mgradyn), [Ligan Cai](https://github.com/Tsailgan), and [Zeynal Mardanli](https://github.com/Lshiroc). The architecture figures are from the PipaBio manuscript.

[MIT license](LICENSE)
