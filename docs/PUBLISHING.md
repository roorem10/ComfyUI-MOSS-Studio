# Packaging and publication

The [source repository](https://github.com/roorem10/ComfyUI-MOSS-Studio) includes the complete Studio add-on. Keep the top-level files and hidden Git configuration when preparing a maintenance branch.

## Build from a clean checkout

Follow the [developer checks](../CONTRIBUTING.md) and [validation notes](VALIDATION.md), then run the following command from the repository root.

```sh
python -B scripts/package_release.py --output dist
```

The build writes `MOSS_Image_Studio-v1.2.0.zip` and `SHA256SUMS.txt`. Confirm that extraction leaves a single `moss_studio` directory containing `__init__.py` directly inside it. The installer contains source files only. No model weights or personal Studio data are included.

## Publish

1. Check that the intended commit is on the default branch and that its files match the clean checkout. Review the GitHub Actions run if enabled.
2. Create a draft for tag `v1.2.0` targeting that exact commit. Use the [release notes](RELEASE_v1.2.0.md) and attach the ZIP and checksum.
3. Confirm both assets have uploaded and their SHA-256 digests match the local files. Publish, then check the tag target and the download links.
4. Run a small local render before archiving. The automatic GitHub source ZIP also works if the extracted project folder is renamed to `moss_studio`.

The packaging script only builds local files. Comfy Registry publication is separate.
