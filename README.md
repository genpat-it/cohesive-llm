# Cohesive LLM v2

Cohesive LLM is a self-hosted workspace for Nextflow DSL2. You can discuss an analysis, ask the assistant to write or edit a workflow, and inspect the saved code and outputs. Import a project from a ZIP file or a public Git repository, or start with an empty project.

## Architecture

```mermaid
flowchart LR
    A["Workflow Studio"] --> B{"Auto"}
    B --> C["Discussion · read-only"]
    B --> D["Workflow assistant"]
    C --> E["Project and source lookup"]
    D --> F["Saved Nextflow project"]
    F --> G["Code and visual editor"]
    F --> H["Run or verify in Nextflow"]
    H --> I["Logs, results and findings"]
    I -->|"Finding during chat"| D
    C <--> J["Qwen4 endpoint"]
    D <--> J
```

Auto selects discussion for questions and workflow tools for requests to create, edit, or run code. You can choose a mode yourself. The visual editor lets you expand a subworkflow, open the code behind a connection, and review a draft before applying or undoing an edit.

| Directory | Contents |
| --- | --- |
| `frontend/` | Chat, code, diagrams, and checks |
| `backend/` | API, SQLite storage, and the Pi worker |
| `scripts/`, `environments/` | Setup scripts and tool versions |
| `examples/` | Small project for trying Studio |

## Quickstart

Install Node.js 24+, Python 3.11 or 3.12 with `venv`, Java 21+, Git, and ripgrep. Run these commands from the repository root.

```sh
git clone --branch v2 https://github.com/genpat-it/cohesive-llm.git
cd cohesive-llm
npm ci --ignore-scripts
cp .env.example .env
mkdir -p data/public
python3 scripts/install-tools.py
python3 scripts/install-parser.py
python3 scripts/install_nextflow_graph.py
```

Connect to Qwen4 with the `LLM_BASE_URL` and `LLM_MODEL` settings in `.env`. The example uses the forwarded address `http://127.0.0.1:18005/v1` and the alias `qwen4-35b-a3b-w4a16`. Start or forward the model endpoint first. See the [Qwen4 setup](docs/qwen4.md) for the GPU server and SSH commands.

```sh
curl -fsS http://127.0.0.1:18005/v1/models
npm run dev:demo
```

In a second terminal, run `npm run dev`. Open **http://127.0.0.1:5173** and sign in with **admin / admin**. The local demo uses `.runtime/demo` for its database and projects.

To make IZS modules available for source lookup, run `bash scripts/install-izs-sources.sh`. This downloads the pinned [cohesive-ngsmanager](https://github.com/genpat-it/cohesive-ngsmanager) source to `data/public/izs`. Studio manages its own accounts and projects in SQLite.

### Try a workflow

Create a ZIP file and import it in Studio.

```sh
(cd examples/sample-runs && zip ../../sample-runs.zip main.nf samples.csv)
```
 Open **Workflow** to see how three input rows are grouped under two samples. Expand `GROUP_RUNS` to see the grouping steps.

- **Run workflow** launches Nextflow. The log shows two samples in the full report and one in the review list.
- **Verify current workflow** runs the saved workflow in a temporary copy when a fresh check is needed. Open **Checks** for the findings and any requirements that remain unverified.
- Open **Inputs** in the visual editor. Change the minimum from two runs to one and check the draft. After applying and running, the review list should contain both samples. Undo restores the previous setting.

## Deploy

Use Docker on a host that can reach the model endpoint. Keep project storage on a persistent volume and serve the frontend and API on HTTPS subdomains of the same domain. Set these values in a deployment environment file.

| Setting | Value |
| --- | --- |
| `FRONTEND_ORIGINS`, `VITE_API_URL` | HTTPS frontend and API origins, respectively |
| `IZS_HOST_RUNTIME`, `IZS_HOST_SOURCES` | Absolute directories on the Docker host. Use a dedicated source library directory. |
| `LLM_BASE_URL` | OpenAI-compatible URL reachable from both the API and worker containers |
| `LLM_MODEL`, `LLM_API_KEY` | Served model alias and API key, when required |

Create the runtime and source directories, then run the following. Substitute the path to your deployment environment file.

```sh
docker compose --env-file .env.deploy --profile build build worker api frontend
docker compose --env-file .env.deploy up -d api frontend
read -r -s STUDIO_PASSWORD
printf '%s\n' "$STUDIO_PASSWORD" | docker compose --env-file .env.deploy exec -T api npm run admin -- --username scientist
unset STUDIO_PASSWORD
```

Use a password of at least 12 characters. The API and frontend bind to host loopback ports 8787 and 8088. Put your reverse proxy in front of them and disable buffering for the API event stream.

## Checks for contributors

Run `npm test` and `npm run build` after installing the tools above. See [LICENSE](LICENSE) for reuse terms.
