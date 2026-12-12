# Voice with Docker Compose

The `docker-compose.yml` in the root of this repo runs [Speaches](https://speaches.ai), the optional service for dictation and for reading replies aloud. The app works without it.

This file covers Docker Compose, GPUs and other settings. For what the features do, the install without this repo, and System 1, see [INSTALL.md](../INSTALL.md#optional-local-features).

The compose file runs Speaches only. It never starts Ollama or touches its models.

## Start

In the root of the repo:

```bash
docker compose --profile cpu up -d
```

Download the models once. They stay in the volume `speaches-hf-cache`. In PowerShell, write `curl.exe`.

```bash
curl -X POST "http://127.0.0.1:8000/v1/models/Systran%2Ffaster-distil-whisper-large-v3"
```

```bash
curl -X POST "http://127.0.0.1:8000/v1/models/speaches-ai%2FKokoro-82M-v1.0-ONNX-fp16"
```

The app finds the service at `127.0.0.1:8000`. Then turn on **Voice input** and **Read replies aloud** in the chat, under **Settings** → **Voice add-ons**.

| To do this         | Run                                    |
| ------------------ | -------------------------------------- |
| Check that it runs | `curl http://127.0.0.1:8000/health`    |
| List its models    | `curl http://127.0.0.1:8000/v1/models` |
| Read its log       | `docker logs -f agent-speaches`        |
| Stop it            | `docker compose --profile cpu down`    |

## Use an NVIDIA GPU

First check that Docker can see the GPU:

```bash
docker run --rm --gpus all nvidia/cuda:12.0.0-base-ubuntu22.04 nvidia-smi
```

If this fails on Windows, update the [NVIDIA driver](https://www.nvidia.com/drivers), and turn on the WSL 2 engine in Docker Desktop. Stay on the CPU until it works.

Then stop the CPU service, and start the other one:

```bash
docker compose --profile gpu up -d
```

## Change the defaults

Copy `.env.docker.example` to `.env.docker`, which Git ignores, and change what you need there. Then start it with that file:

```bash
docker compose --env-file .env.docker up -d
```

- **Models in a folder of your own:** set `SPEACHES_HF_CACHE_DIR` to a full path. Never use the folder of Ollama's models.
- **GPU:** set `COMPOSE_PROFILES=gpu`.
- **Less memory:** models stay loaded by default. Set `SPEACHES_STT_MODEL_TTL` to the seconds after which an idle model is unloaded.

To use another model, voice or address in the app, see the `SPEACHES_*` and `VOICE_*` settings in [.env.example](../.env.example).

## Models

### Dictation (STT)

| Model                                    | When                                       |
| ---------------------------------------- | ------------------------------------------ |
| `Systran/faster-distil-whisper-large-v3` | The default. Accurate, and fast on a GPU   |
| `Systran/faster-whisper-medium`          | When the default is too heavy for your CPU |

If you change it, set the same name in `SPEACHES_STT_MODEL`. The app turns dictation on only when the service lists that exact model.

### TTS model

`speaches-ai/Kokoro-82M-v1.0-ONNX-fp16`, about 200 MB, with English voices.

Speaches 0.1.0 can pick the CPU for this model by chance, so the GPU service sets `PYTHONHASHSEED=0`. After you update the image, check that this prints `CUDAExecutionProvider`:

```bash
docker exec agent-speaches /home/ubuntu/speaches/.venv/bin/python -c "import onnxruntime as o; print(list(set(o.get_available_providers())-{'TensorrtExecutionProvider'})[0])"
```
