# MOSS Image Studio v1.2.0

Choose Quick Preview, Balanced or Cinematic while keeping your prompt and seed. Import compatible MOSS workflow settings directly into Studio. Existing version 1 projects remain supported.

## What's new

- Save and rename prompt pairs, reuse settings from the last 30 runs and resume tracking a pending job when returning to Studio.
- Pin a result for A/B comparison, turn the selected image into a new source or download a batch as one ZIP.
- Save an optional portable project containing the source image. Only share it if you intend to share that picture.
- Switch themes, use keyboard shortcuts, find missing model files and see warnings about larger workloads.
- Export workflows with labels that reflect the actual render settings.

## Install

Download **MOSS_Image_Studio-v1.2.0.zip** below. Optionally compare its SHA-256 hash with **SHA256SUMS.txt**. Stop ComfyUI, extract the archive and place the single `moss_studio` folder inside `custom_nodes`. Replace any previous copy. Restart ComfyUI and open `/moss-studio` on that server. Refresh with Ctrl+F5 after an upgrade.

[Installation guide](https://github.com/roorem10/ComfyUI-MOSS-Studio/blob/v1.2.0/docs/INSTALLATION.md) · [Model files](https://huggingface.co/Comfy-Org/MOSS-Image)

ComfyUI with native MOSS support and compatible weights are required. Image-to-image remains experimental. Automated coverage includes a browser test with simulated ComfyUI responses. Test a small render locally before starting a large batch.
