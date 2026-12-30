"""Optional local integration check. Run with python tests/browser_smoke.py.

Install the Playwright Python package and its Chromium browser for this test,
or set CHROMIUM_PATH to a local Chromium executable. No ComfyUI server,
model weights or external requests are used.
"""
import base64
import io
import json
import os
from pathlib import Path
import struct
from urllib.parse import parse_qs, urlsplit
import zipfile
import zlib

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
ORIGIN = "http://localhost:8188"
INT8 = "moss_image_sft_int8_convrot.safetensors"
SMALL = "flux2-vae_small.safetensors"


def pixel(rgb):
    """A valid, distinct 1x1 PNG for each mock result."""
    def chunk(kind, data):
        return (struct.pack(">I", len(data)) + kind + data
                + struct.pack(">I", zlib.crc32(kind + data)))
    header = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
            + chunk(b"IDAT", zlib.compress(b"\0" + rgb)) + chunk(b"IEND", b""))


def schema_for(graph):
    schema = {}
    for node in graph["nodes"]:
        if node["type"] == "Note":
            continue
        required = {}
        for field in node["inputs"]:
            name, kind = field["name"], field["type"]
            if kind == "COMBO":
                kind = [node["widgets_values_named"][name]]
            required[name] = [kind, {}]
        schema[node["type"]] = {"input": {"required": required}}
    schema["UNETLoader"]["input"]["required"]["unet_name"][0].append(INT8)
    sampler = schema["KSampler"]["input"]["required"]
    sampler["sampler_name"][0].append("er_sde")
    sampler["scheduler"][0].append("simple")
    schema["LoadImage"] = {"input": {"required": {"image": [[], {}]}}}
    for name, fields in {
        "ImageScale": dict(image="IMAGE", width="INT", height="INT",
                           upscale_method=["lanczos"], crop=["center", "disabled"]),
        "VAEEncode": dict(pixels="IMAGE", vae="VAE"),
        "RepeatLatentBatch": dict(samples="LATENT", amount="INT")
    }.items():
        schema[name] = {"input": {"required": {key: [kind, {}] for key, kind in fields.items()}}}
    return schema


class ComfyFixture:
    def __init__(self):
        self.graph = json.loads((ROOT / "workflow.json").read_text(encoding="utf-8"))
        self.schema = schema_for(self.graph)
        self.jobs = []
        self.pending = True
        self.outputs = {"first.png": pixel(b"\xf0\x60\x00"), "second.png": pixel(b"\x10\x30\xe0")}
        self.uploads = {}
        self.unexpected = []

    def handle(self, route):
        req = route.request
        parsed = urlsplit(req.url)
        path = parsed.path
        if not req.url.startswith(ORIGIN + "/"):
            self.unexpected.append(req.url)
            return route.abort()
        if path in ("/moss-studio", "/moss-studio/"):
            return route.fulfill(path=ROOT / "web/index.html", content_type="text/html; charset=utf-8")
        if path == "/moss-studio/workflow.json":
            return route.fulfill(json=self.graph)
        if path.startswith("/moss-studio/assets/"):
            file = ROOT / "web" / Path(path).name
            mime = "text/css" if file.suffix == ".css" else "text/javascript"
            return route.fulfill(path=file, content_type=mime)
        if path.startswith("/object_info/"):
            kind = Path(path).name
            return route.fulfill(json={kind: self.schema[kind]} if kind in self.schema else {})
        if path == "/prompt":
            self.jobs.append(req.post_data_json)
            return route.fulfill(json={"prompt_id": str(len(self.jobs))})
        if path == "/queue":
            return route.fulfill(json={"queue_running": [[0, str(len(self.jobs))]], "queue_pending": []})
        if path.startswith("/history/"):
            key = Path(path).name
            count = self.jobs[int(key) - 1]["extra_data"]["moss_studio"]["settings"]["batch"]
            images = [{"type": "output", "filename": n} for n in list(self.outputs)[:count]]
            job = {"status": {"completed": True}, "outputs": {"18": {"images": images}}}
            return route.fulfill(json={} if self.pending else {key: job})
        if path == "/view":
            query = parse_qs(parsed.query)
            sources = self.uploads if query["type"] == ["input"] else self.outputs
            return route.fulfill(body=sources[query["filename"][0]], content_type="image/png")
        if path == "/upload/image":
            name = f"source-{len(self.uploads)}.png"
            self.uploads[name] = next(data for data in self.outputs.values() if data in req.post_data_buffer)
            self.schema["LoadImage"]["input"]["required"]["image"][0].append(name)
            return route.fulfill(json={"name": name, "type": "input"})
        if path != "/favicon.ico":
            self.unexpected.append(req.url)
        route.fulfill(status=404)


def exercise(browser):
    mock, errors = ComfyFixture(), []
    context = browser.new_context(accept_downloads=True, service_workers="block")
    context.route("**/*", mock.handle)
    # Simulate a disconnected live progress channel. The HTTP fallback must still work.
    context.add_init_script("window.WebSocket = class { close() {} };")
    context.set_default_timeout(6000)
    context.on("weberror", lambda error: errors.append(str(error.error)))

    def open_page():
        tab = context.new_page()
        tab.goto(ORIGIN + "/moss-studio/")
        expect(tab.locator("#connection")).to_have_text("ComfyUI connected")
        return tab

    def download(action):
        with page.expect_download() as event:
            action()
        return event.value.path().read_bytes()

    def upload(contents):
        page.set_input_files("#project-file", {"name": "test.json", "mimeType": "application/json",
                                              "buffer": contents})

    page = open_page()
    page.click("#theme")
    expect(page.locator("html")).to_have_attribute("data-theme", "light")
    page.fill("#prompt", "A blue lamp")
    page.fill("#seed", "142")
    page.click("#quick")
    expect(page.locator("#generate")).to_be_disabled()
    expect(page.locator("#install-hints a")).to_have_attribute(
        "href", "https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/vae/" + SMALL)
    mock.schema["VAELoader"]["input"]["required"]["vae_name"][0].append(SMALL)
    page.evaluate("document.querySelector('#diagnostics').open = true")
    page.click("#recheck")
    expect(page.locator("#generate")).to_be_enabled()
    for button, width, steps in [("balanced", 1920, 50), ("cinematic", 2560, 50), ("quick", 1024, 25)]:
        page.click("#" + button)
        expect(page.locator("#width")).to_have_value(str(width))
        expect(page.locator("#steps")).to_have_value(str(steps))
        expect(page.locator("#seed")).to_have_value("142")
        expect(page.locator("#prompt")).to_have_value("A blue lamp")

    page.click("#library-prompts summary")
    page.fill("#library-name", "Lamp")
    page.click("#library-save")
    page.fill("#library-name", "Desk lamp")
    page.click("#library-rename")
    expect(page.locator("#library-choices")).to_have_value("Desk lamp")
    page.fill("#prompt", "Changed")
    page.click("#library-load")
    expect(page.locator("#prompt")).to_have_value("A blue lamp")
    saved = download(lambda: page.keyboard.press("Control+s"))
    page.fill("#prompt", "A new idea")
    upload(saved)
    expect(page.locator("#prompt")).to_have_value("A blue lamp")
    expect(page.locator("#generate")).to_be_enabled()
    page.fill("#batch", "2")
    page.keyboard.press("Control+Enter")
    expect(page.locator("#job-state")).to_have_text("Generating your image")
    page.close()
    mock.pending = False
    page = open_page()
    expect(page.locator("#job-state")).to_have_text("Image complete")
    expect(page.locator("html")).to_have_attribute("data-theme", "light")
    assert len(mock.jobs) == 1, "Restoring a pending job submitted it twice"
    assert mock.jobs[0]["prompt"]["16"]["inputs"]["steps"] == 25

    page.click("#compare-pin")
    page.keyboard.press("ArrowRight")
    page.click("#compare-open")
    expect(page.locator("#compare-dialog")).to_be_visible()
    page.keyboard.press("ArrowRight")
    expect(page.locator("#compare-range")).to_have_value("51")
    page.keyboard.press("Escape")
    batch = download(lambda: page.click("#batch-zip"))
    with zipfile.ZipFile(io.BytesIO(batch)) as archive:
        assert [archive.read(name) for name in archive.namelist()] == list(mock.outputs.values())
    graph = download(lambda: page.click("#export-workflow"))
    page.fill("#steps", "12")
    upload(graph)
    expect(page.locator("#steps")).to_have_value("25")
    expect(page.locator("#generate")).to_be_enabled()

    page.click("#use-source")
    expect(page.locator("#source_image")).to_have_value("source-0.png")
    assert mock.uploads["source-0.png"] == mock.outputs["second.png"]
    portable = download(lambda: page.click("#portable"))
    assert base64.b64decode(json.loads(portable)["source"]["base64"]) == mock.outputs["second.png"]
    page.click("#remove-source")
    page.once("dialog", lambda dialog: dialog.accept())
    upload(portable)
    expect(page.locator("#source_image")).to_have_value("source-1.png")
    expect(page.locator("#generate")).to_be_enabled()
    page.click("#generate")
    expect(page.locator("#job-state")).to_have_text("Image complete")
    assert mock.jobs[1]["prompt"]["21"]["inputs"]["image"] == "source-1.png"

    page.click("#library-history summary")
    expect(page.locator(".history-view")).to_have_count(2)
    page.locator(".history-view").last.click()
    expect(page.locator("#result-meta")).not_to_contain_text("image-to-image")
    page.fill("#prompt", "Different")
    page.locator(".history-apply").last.click()
    expect(page.locator("#mode")).to_have_value("txt2img")
    expect(page.locator("#prompt")).to_have_value("A blue lamp")
    expect(page.locator("#error")).to_be_hidden()
    assert not errors, errors
    assert not mock.unexpected, mock.unexpected
    context.close()


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH") or None, headless=True)
        try:
            exercise(browser)
        finally:
            browser.close()
    print("MOSS Studio browser smoke test passed with simulated ComfyUI responses.")
