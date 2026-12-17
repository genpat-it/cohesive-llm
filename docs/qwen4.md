# Qwen4 setup

Studio uses an OpenAI-compatible API with tool calling. The configuration below is the Qwen4-35B-A3B setup used on a Linux x86-64 server with one NVIDIA L40S.

## Connect Studio

The GPU server listens on its own loopback port 8005. Forward it to port 18005 on the computer running Studio. Replace `gpu-host` with your SSH host.

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:18005:127.0.0.1:8005 gpu-host
```

Set the endpoint in Studio's `.env`.

```dotenv
LLM_BASE_URL=http://127.0.0.1:18005/v1
LLM_MODEL=qwen4-35b-a3b-w4a16
LLM_API_KEY=local
LLM_OUTPUT_TOKENS=16384
LLM_ENABLE_THINKING=true
```

Run `curl -fsS http://127.0.0.1:18005/v1/models` and look for the alias. Studio sends low reasoning for Auto turns and allows up to 16,384 output tokens per agent response. For Docker, use a private URL or a host forward reachable from both the API and worker containers. The loopback address in a container belongs to that container.

## Set up the GPU server

Use Python 3.12, Git, `patch`, a driver compatible with the CUDA 13.2 wheel, and storage for the model files and runtime caches. The target download is about 46 GB. The launch command offloads the n-gram embedding table to host memory, so allow room for the table and the rest of the process. Set `QWEN4_DIR` to an absolute directory on a volume with enough space.

Run these commands from the Cohesive LLM checkout on the GPU host.

```sh
export QWEN4_DIR=/absolute/path/to/qwen4
mkdir -p "$QWEN4_DIR"
python3.12 -m venv "$QWEN4_DIR/venv"
. "$QWEN4_DIR/venv/bin/activate"
python -m pip install uv huggingface_hub

VLLM_COMMIT=e83a7cd0880af59aeac496be5c75aa9d4c1d53f4
uv pip install --torch-backend=cu132 \
  --extra-index-url "https://wheels.vllm.ai/$VLLM_COMMIT/cu132" \
  'vllm==0.35.0rc1.dev275+ge83a7cd08'

hf download Tech2wild/Qwen4-35B-A3B-W4A16-FP8PLE \
  --revision ee8dacf40c7a45f43a4ede1843499e99cbfb09b1 \
  --local-dir "$QWEN4_DIR/target"
hf download RadixArk/Qwen4-35B-A3B-Dflash2 \
  --revision cb9d9b21871526620506c9a6fb4d3f5ffff1bdc7 \
  --local-dir "$QWEN4_DIR/draft"

PATCH="$PWD/scripts/server/patches/qwen4-vllm-e83a7cd/qwen4_dflash2_taps.diff"
SITE="$(python -c 'import sysconfig; print(sysconfig.get_path("purelib"))')"
patch --dry-run -d "$SITE" -p1 --fuzz=0 < "$PATCH"
patch -d "$SITE" -p1 --fuzz=0 < "$PATCH"
```

The [patch record](../scripts/server/patches/qwen4-vllm-e83a7cd/provenance.json) gives the patch hash, upstream source and expected vLLM files. The tap patch makes the target's hidden states available to the speculative decoder. The launch uses the checkpoint's Qwen4 tokenizer implementation through `--trust-remote-code`. Review the pinned model and tokenizer sources on the GPU host before launching.

```sh
SPEC="$(python -c 'import json,os; print(json.dumps({"method":"dflash","model":os.environ["QWEN4_DIR"]+"/draft","num_speculative_tokens":7}))')"

vllm serve "$QWEN4_DIR/target" \
  --served-model-name qwen4-35b-a3b-w4a16 \
  --host 127.0.0.1 --port 8005 \
  --tensor-parallel-size 1 --language-model-only --dtype bfloat16 \
  --max-model-len 65536 --max-num-seqs 1 --max-num-batched-tokens 4096 \
  --gpu-memory-utilization 0.90 --load-format safetensors \
  --enable-prefix-caching --enable-chunked-prefill \
  --engram-config '{"cpu_offload":true}' \
  --kv-cache-dtype nvfp4 --attention-config.indexer_kv_dtype fp8 \
  --trust-remote-code --tokenizer-mode qwen4 \
  --enable-auto-tool-choice --tool-call-parser qwen4 --reasoning-parser qwen4 \
  --speculative-config "$SPEC"
```

Check `curl -fsS http://127.0.0.1:8005/v1/models` on the server and then test a Studio request that reads a file. The model list checks connectivity. The Studio request checks that the server and client agree on how to exchange a tool call and its result.
