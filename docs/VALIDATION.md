# Validation for v1.2.0

## Test coverage

| Check | Coverage |
| --- | --- |
| JavaScript | Preset settings, importing compatible graphs, export labels, input checks, graph connections, image-to-image, history, prompt pairs, batch ZIPs and portable files |
| Python routes | Page and asset serving, workflow delivery, scoped job cancellation and older-queue fallback |
| Browser | Simulated ComfyUI, presets, missing-model links, saved prompts, project import, batch downloads, A/B comparison, pending-job recovery, image reuse, theme and keyboard controls |
| Repository and package | Local document links, assets, version consistency, starter project, issue templates, workflow configuration, installable ZIP and SHA-256 |

## Run the checks

Use Node.js 20+ and Python 3.10+ in an isolated development environment.

```sh
python -m pip install -r requirements-dev.txt
node --test tests/*.test.mjs
python -B -m unittest discover -s tests -p "test_*.py" -v
python -B scripts/check_repository.py
python -B scripts/package_release.py --output dist
```

GitHub Actions runs these checks on pushes and pull requests when enabled. For the optional end-to-end browser check, install Playwright in your development environment.

```sh
python -m pip install playwright
python -m playwright install chromium
python -B tests/browser_smoke.py
```

Set `CHROMIUM_PATH` if you want to use an existing Chromium binary. Normal Studio use requires none of these development packages.

## Scope

The browser suite exercises the actual Studio UI with simulated HTTP responses. The Python tests serve real local routes against a stub ComfyUI queue. These tests do not measure GPU memory, inference performance or visual quality. For a local acceptance test, try a 768 × 768 image, compare two seeds and reuse one result as an image-to-image source.

The owner reported successful testing of v1.1.0 on October 21, 2026. The earlier screenshot shows SFT BF16 at 2560 × 1440, 100 steps and 8:24 elapsed. The example PNG is 2048 × 1152. The starter uses seed 42 at 1344 × 768 with 50 steps. It is a starting point for experimentation.
