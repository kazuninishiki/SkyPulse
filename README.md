# SkyPulse v1.0

3D global flight tracker: Three.js Earth globe, live OpenSky ADS-B data, great-circle routes, and an optional WebGPU HUD overlay.

## Requirements

- Python 3.11+
- [uv](https://docs.astral.sh/uv/) (recommended) or pip

## Quick start

```bash
git clone https://github.com/kazuninishiki/SkyPulse.git
cd SkyPulse
uv sync
cp .env.example .env   # optional — defaults are fine for local use
uv run skypulse
# or: uv run python run.py
```

Open **http://localhost:27018** (or the host/port you set).

## Configuration

Environment variables (see `.env.example`):

| Variable | Default | Description |
|----------|---------|-------------|
| `HOST` | `0.0.0.0` | Bind address |
| `PORT` | `27018` | HTTP port |
| `FLASK_DEBUG` | `false` | Flask debug mode |
| `SECRET_KEY` | random per start | Set in production |

Load from `.env` in the project root via `python-dotenv`.

## Production (systemd)

1. Clone to your server (any path).
2. `uv sync` in the project root.
3. Copy and edit `deploy/environment.example` → `/etc/default/skypulse`.
4. Copy `deploy/skypulse.service.example` → `/etc/systemd/system/skypulse.service`, replace `SKYPULSE_USER` and `SKYPULSE_ROOT`.
5. `sudo systemctl daemon-reload && sudo systemctl enable --now skypulse`.

Use your machine hostname or IP with `PORT` (e.g. `http://myhost:27018`).

## Publishing / remotes

This repo is ready for public GitHub. Add your own `origin`; do not commit credentials in remote URLs. An existing private Gitea remote can coexist as a second remote.

## API

| Endpoint | Description |
|----------|-------------|
| `GET /` | Main UI |
| `GET /api/flights` | Flights, routes, `?refresh=1` busts cache |
| `GET /api/airports` | Hub airports |
| `GET /api/geo/countries` | GeoJSON borders |
| `GET /api/country?lat=&lon=` | Country name at point |
| `GET /api/heatmap/cached` | Flight density grid |

## Stack

Flask · Three.js (ES modules) · optional WebGPU overlay · uv

## License

MIT — see [LICENSE](LICENSE).