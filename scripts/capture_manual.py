"""Regenerate the online manual's real screenshots.

The manual shows the app itself: 3D scene states, the header menus, the control panels and
two whole-page maps. This script drives the running app in headless Chromium, saves each
state as a WebP in assets/manual/ and writes the manifest the manual reads
(assets/manual/manifest.json and manual-shots.mjs: file names, sizes and the element boxes
that the numbered call-outs point at). Re-run it whenever the scene or the layout changes,
then commit the new images together with the manifest.

  npm run dev                      # in another terminal
  HA_APP_URL=http://127.0.0.1:4173 python3 scripts/capture_manual.py

Optional: HA_CHROMIUM, HA_CHROMIUM_ARGS (for example
"--use-angle=swiftshader --enable-unsafe-swiftshader" on machines without a GPU),
HA_WEBP_QUALITY (default 80), --only id1,id2 to redo a few images (the rest keep their
files and manifest entries), --sheet to also write a contact sheet of the 3D shots.
Requires Python Playwright and Pillow.
"""

import argparse
import asyncio
import io
import json
import os
import shlex
import shutil
import sys
from pathlib import Path

from PIL import Image, ImageDraw
from playwright.async_api import async_playwright

ROOT = Path(__file__).resolve().parents[1]
APP_URL = os.environ.get("HA_APP_URL", "http://127.0.0.1:4173")
CHROMIUM = os.environ.get("HA_CHROMIUM") or shutil.which("chromium") or shutil.which("google-chrome")
CHROMIUM_ARGS = shlex.split(os.environ.get("HA_CHROMIUM_ARGS", ""))
QUALITY = int(os.environ.get("HA_WEBP_QUALITY", "80"))
OUT = ROOT / "assets" / "manual"
MANIFEST_JSON = OUT / "manifest.json"
MANIFEST_MJS = ROOT / "manual-shots.mjs"

STAGE = (720, 450)  # CSS pixels of the captured 3D stage
STAGE_SCALE = 4 / 3  # device scale factor: stage images are 960 x 600
STAGE_PX = (round(STAGE[0] * STAGE_SCALE), round(STAGE[1] * STAGE_SCALE))
PHONE = (390, 844)  # CSS pixels: the narrow layout, where controls stay readable when the images are small
DESKTOP = (1100, 800)
UI_SCALE = 2

LIPS = dict(view="back", hand="hidden")  # the lips and the holes from the player's side; there the face is an outline
# 3D scene states. Keys: category, position, transparency, hand, openness, view (a preset), keys, drag.
STAGE_SHOTS = {
    "first-screen": dict(marks={"title": ".stage-top h2", "badge": "#view-status", "hint": "#viewer-help", "legend": ".stage-legend"}),
    "drag-right": dict(drag=(140, 0)),
    "scene-above": dict(keys=["ArrowUp"] * 8, hand="hidden"),
    "scene-below": dict(keys=["ArrowDown"] * 6, hand="hidden"),
    "view-front": dict(view="front", hand="hidden"),
    "view-back": dict(view="back", hand="hidden"),
    "view-left": dict(view="left", hand="hidden"),
    "view-right": dict(view="right", hand="hidden"),
    "transp-0": dict(transparency=0),
    "transp-30": dict(transparency=30),
    "transp-50": dict(transparency=50),
    "transp-100": dict(transparency=100),
    "pos-a": dict(position="place-1", **LIPS),
    "pos-d": dict(position="place-4", **LIPS),
    "pos-g": dict(position="place-10", **LIPS),
    "hand-hold": dict(hand="hold", view="right"),
    "hand-open": dict(hand="open", view="right"),
    "cup-50": dict(hand="manual", openness=50, view="right"),
    "frame-hidden": dict(view="right", hand="hidden"),
    "occlusion-hold": dict(view="front", hand="hold"),
    "occlusion-hidden": dict(view="front", hand="hidden"),
    "inst-tremolo": dict(category="tremolo", **LIPS),
    "inst-diatonic": dict(category="diatonic", **LIPS),
    "inst-chromatic": dict(category="chromatic", position="place-5", **LIPS),
}


async def ready(page, hands=True):
    """The instrument, the face and the hands are on screen: they load one after another."""
    await page.wait_for_function(
        "() => { const a = document.getElementById('app'); return a.dataset.load === 'ready' && a.dataset.model !== '' && a.dataset.face === 'ready'; }"
    )
    if hands:
        await page.wait_for_function(
            "() => { const note = document.getElementById('hand-note').textContent;"
            " return !note.includes('불러오는 중') && !document.querySelector('[data-hand=hold]').disabled; }"
        )


async def frames(page, count=3):
    await page.evaluate(
        "(n) => new Promise(done => { const step = k => k ? requestAnimationFrame(() => step(k - 1)) : done(); step(n); })",
        count,
    )
    await page.wait_for_timeout(120)


async def set_range(page, selector, value):
    await page.locator(selector).evaluate(
        "(el, v) => { el.value = String(v); el.dispatchEvent(new Event('input', { bubbles: true })); }", value
    )


async def choose_category(page, category):
    await page.locator(f'[data-category="{category}"]').click()
    await page.wait_for_function(
        "(id) => document.querySelector(`[data-category=${id}]`).getAttribute('aria-pressed') === 'true' &&"
        " document.getElementById('app').dataset.load === 'ready'",
        arg=category,
    )


async def apply(page, spec):
    """Move a freshly loaded app to the state a shot describes. Reduced motion is on, so changes are immediate."""
    category = spec.get("category", "diatonic")
    if category != "diatonic":
        await choose_category(page, category)
    if spec.get("position"):
        await page.locator("#position").evaluate(
            "(el, v) => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }", spec["position"]
        )
    if spec.get("transparency"):
        await set_range(page, "#head-transparency", spec["transparency"])
    hand = spec.get("hand", "hold")
    if category != "diatonic" and hand == "hidden":
        await page.locator('button[data-hand="hidden"]').click()
    if category == "diatonic":  # the shots of hand poses all use the ten-hole grip; 'hold' is the start state
        if hand == "manual":
            await set_range(page, "#hand-openness", spec.get("openness", 0))
        elif hand != "hold":
            await page.locator(f'button[data-hand="{hand}"]').click()
    if spec.get("view"):
        await page.locator(f'button[data-view="{spec["view"]}"]').click()
        await page.wait_for_function("(v) => document.getElementById('app').dataset.view === v", arg=spec["view"])
    if spec.get("keys"):
        await page.locator("#viewer").focus()
        for key in spec["keys"]:
            await page.keyboard.press(key)
    if spec.get("drag"):
        box = await page.locator("#viewer").bounding_box()
        cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        await page.mouse.move(cx, cy)
        await page.mouse.down()
        await page.mouse.move(cx + spec["drag"][0], cy + spec["drag"][1], steps=8)
        await page.mouse.up()
    await frames(page)
    await page.evaluate("() => document.activeElement?.blur?.()")  # no focus ring on the canvas
    await frames(page, 1)


def to_webp(png_bytes, path, quality=QUALITY):
    image = Image.open(io.BytesIO(png_bytes)).convert("RGB")
    image.save(path, "WEBP", quality=quality, method=6)
    return image.size, path.stat().st_size


async def doc_rects(page, selectors):
    """Bounding boxes (CSS px, document coordinates) of each selector's first match."""
    return await page.evaluate(
        """(map) => Object.fromEntries(Object.entries(map).map(([name, selector]) => {
          const el = document.querySelector(selector);
          if (!el) throw new Error('missing element for ' + name + ': ' + selector);
          const r = el.getBoundingClientRect();
          return [name, [r.left + scrollX, r.top + scrollY, r.width, r.height]];
        }))""",
        selectors,
    )


def union(*rects):
    x0 = min(r[0] for r in rects)
    y0 = min(r[1] for r in rects)
    x1 = max(r[0] + r[2] for r in rects)
    y1 = max(r[1] + r[3] for r in rects)
    return [x0, y0, x1 - x0, y1 - y0]


async def shoot_region(page, shot_id, rect, scale, marks=None, pad=(8, 8, 8, 8), quality=QUALITY):
    """Screenshot a document rectangle (with padding top, right, bottom, left) and map the marks into image pixels."""
    page_width = await page.evaluate("() => document.documentElement.scrollWidth")
    x0 = max(0, rect[0] - pad[3])
    y0 = max(0, rect[1] - pad[0])
    x1 = min(page_width, rect[0] + rect[2] + pad[1])
    y1 = rect[1] + rect[3] + pad[2]
    png = await page.screenshot(full_page=True, clip={"x": x0, "y": y0, "width": x1 - x0, "height": y1 - y0})
    (width, height), size = to_webp(png, OUT / f"{shot_id}.webp", quality)
    entry = {"file": f"{shot_id}.webp", "width": width, "height": height, "bytes": size}
    if marks:
        entry["marks"] = {
            name: [round((box[0] - x0) * scale), round((box[1] - y0) * scale), round(box[2] * scale), round(box[3] * scale)]
            for name, box in (await doc_rects(page, marks)).items()
        }
    print(f"{shot_id:24s} {size / 1024:6.1f} KB  {width}x{height}", flush=True)
    return entry


async def new_page(browser, viewport, scale, errors, init_script=None):
    context = await browser.new_context(
        viewport={"width": viewport[0], "height": viewport[1]}, device_scale_factor=scale, reduced_motion="reduce"
    )
    page = await context.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    if init_script:
        await page.add_init_script(init_script)
    return context, page


async def capture_stage(browser, wanted, errors, shots):
    context, page = await new_page(browser, (900, 1000), STAGE_SCALE, errors)
    for shot_id, spec in STAGE_SHOTS.items():
        if wanted and shot_id not in wanted:
            continue
        # A fresh load per shot: every image starts from the state a first-time visitor sees.
        await page.goto(APP_URL, wait_until="domcontentloaded")
        await ready(page)
        await page.add_style_tag(
            content=f"main.shell {{ width: {STAGE[0] + 2}px !important; }} #stage {{ min-height: {STAGE[1]}px !important; }}"
        )
        await apply(page, spec)
        stage = (await doc_rects(page, {"stage": "#stage"}))["stage"]
        marks = {name: sel for name, sel in spec.get("marks", {}).items()}
        entry = await shoot_region(page, shot_id, stage, STAGE_SCALE, marks or None, pad=(0, 0, 0, 0))
        assert (entry["width"], entry["height"]) == STAGE_PX, f"{shot_id}: unexpected size {entry['width']}x{entry['height']}"
        shots[shot_id] = entry
    await context.close()


async def open_menu(page, menu_id):
    if not await page.locator(f"#{menu_id}").evaluate("el => el.open"):
        await page.locator(f"#{menu_id} summary").click()
    await page.wait_for_function("(id) => document.getElementById(id).open", arg=menu_id)
    await frames(page, 2)


async def menu_shot(page, shot_id, menu_id, marks, shots):
    rects = await doc_rects(page, {"bar": ".topbar", "panel": f"#{menu_id} .menu-popover"})
    shots[shot_id] = await shoot_region(
        page, shot_id, union(rects["bar"], rects["panel"]), UI_SCALE, marks, pad=(0, 0, 10, 0)
    )


async def close_menus(page):
    await page.mouse.click(8, 600)
    await frames(page, 2)


async def capture_ui(browser, wanted, errors, shots):
    context, page = await new_page(browser, PHONE, UI_SCALE, errors)
    await page.goto(APP_URL, wait_until="domcontentloaded")
    await ready(page)
    want = lambda shot_id: not wanted or shot_id in wanted

    if want("ui-header"):
        shots["ui-header"] = await shoot_region(
            page, "ui-header", (await doc_rects(page, {"bar": ".topbar"}))["bar"], UI_SCALE,
            {"brand": ".brand", "menu-transparency": "#menu-transparency summary", "menu-position": "#menu-position summary",
             "menu-breath": "#menu-breath summary", "menu-explain": "#menu-explain summary",
             "help": ".help-link", "manual": "#manual-open"}, pad=(0, 0, 0, 0))

    await set_range(page, "#head-transparency", 40)
    await frames(page, 2)
    if want("menu-transparency"):
        await open_menu(page, "menu-transparency")
        await menu_shot(page, "menu-transparency", "menu-transparency",
                        {"value": "#menu-transparency summary span", "slider": "#transparency", "labels": "#transparency-help",
                         "hint": "#menu-transparency .field-hint"}, shots)
    if want("menu-position"):
        await open_menu(page, "menu-position")
        await menu_shot(page, "menu-position", "menu-position",
                        {"value": "#menu-position summary span", "select": "#menu-position .select-wrap"}, shots)
    if want("menu-breath") or want("menu-explain"):
        await open_menu(page, "menu-breath")
        await page.locator("#breath-blow").click()
        await frames(page, 2)
        if want("menu-breath"):
            await menu_shot(page, "menu-breath", "menu-breath",
                            {"blow": "#breath-blow", "draw": "#breath-draw", "hint": "#input-reason",
                             "value": "#menu-breath summary span"}, shots)
        if want("menu-explain"):
            await open_menu(page, "menu-explain")
            await menu_shot(page, "menu-explain", "menu-explain",
                            {"position": "#learning-position", "breath": "#learning-breath", "result": "#menu-explain .result"}, shots)
    await close_menus(page)

    if want("ui-head-slider"):
        shots["ui-head-slider"] = await shoot_region(
            page, "ui-head-slider", (await doc_rects(page, {"r": ".head-transparency-control"}))["r"], UI_SCALE,
            {"label": ".head-transparency-heading label", "value": "#head-transparency-value", "looks": ".head-looks", "slider": "#head-transparency",
             "help": "#head-transparency-help"}, pad=(0, 2, 2, 2))
    if want("ui-hand-control"):
        shots["ui-hand-control"] = await shoot_region(
            page, "ui-hand-control", (await doc_rects(page, {"r": "#hand-control"}))["r"], UI_SCALE,
            {"heading": ".hand-control-heading", "modes": '.hand-modes[aria-labelledby="hand-heading"]', "openness": ".hand-slider:nth-child(1)",
             "speed": ".hand-slider:nth-child(2)", "note": "#hand-note"}, pad=(2, 2, 2, 2))
    if want("ui-view-bar"):
        await page.locator('button[data-view="back"]').click()
        await frames(page, 2)
        shots["ui-view-bar"] = await shoot_region(
            page, "ui-view-bar", (await doc_rects(page, {"r": ".view-bar"}))["r"], UI_SCALE,
            {"title": ".view-bar-title", "front": '.view-bar button[data-view="front"]', "back": '.view-bar button[data-view="back"]',
             "left": '.view-bar button[data-view="left"]', "right": '.view-bar button[data-view="right"]'}, pad=(2, 2, 2, 2))
    instruments = {"group": "#categories", "status": "#model-status", "diatonic": '[data-category="diatonic"]',
                   "chromatic": '[data-category="chromatic"]', "blues": '[data-category="blues"]', "tremolo": '[data-category="tremolo"]'}
    if want("ui-instruments"):
        shots["ui-instruments"] = await shoot_region(
            page, "ui-instruments", (await doc_rects(page, {"r": ".instrument-strip"}))["r"], UI_SCALE, instruments, pad=(2, 2, 2, 2))
    if want("ui-instruments-blues"):
        await choose_category(page, "blues")
        await frames(page, 2)
        shots["ui-instruments-blues"] = await shoot_region(
            page, "ui-instruments-blues", (await doc_rects(page, {"r": ".instrument-strip"}))["r"], UI_SCALE, instruments, pad=(2, 2, 2, 2))
    if want("ui-hand-control-chromatic"):
        await choose_category(page, "chromatic")
        await frames(page, 2)
        shots["ui-hand-control-chromatic"] = await shoot_region(
            page, "ui-hand-control-chromatic", (await doc_rects(page, {"r": "#hand-control"}))["r"], UI_SCALE,
            {"modes": '.hand-modes[aria-labelledby="hand-heading"]', "slide": "#slide-button", "note": "#hand-note", "status": "#hand-status"}, pad=(2, 2, 2, 2))
    await context.close()


async def capture_failures(browser, wanted, errors, shots):
    want = lambda shot_id: not wanted or shot_id in wanted
    if want("ui-model-error"):
        context, page = await new_page(browser, PHONE, UI_SCALE, errors)
        await page.route("**/models/chromatic-12.json", lambda route: route.abort())
        await page.goto(APP_URL, wait_until="domcontentloaded")
        await ready(page)
        await page.locator('[data-category="chromatic"]').click()
        await page.wait_for_function("() => !document.getElementById('model-retry').hidden")
        await frames(page, 2)
        shots["ui-model-error"] = await shoot_region(
            page, "ui-model-error", (await doc_rects(page, {"r": ".instrument-strip"}))["r"], UI_SCALE,
            {"status": "#model-status", "retry": "#model-retry"}, pad=(2, 2, 2, 2))
        await context.close()
    if want("ui-fallback"):
        context, page = await new_page(browser, PHONE, UI_SCALE, errors,
                                       init_script="HTMLCanvasElement.prototype.getContext = () => null;")
        await page.goto(APP_URL, wait_until="domcontentloaded")
        await page.wait_for_function("() => !document.getElementById('fallback').hidden")
        await frames(page, 2)
        shots["ui-fallback"] = await shoot_region(
            page, "ui-fallback", (await doc_rects(page, {"r": "#stage"}))["r"], UI_SCALE,
            {"message": "#fallback-message", "retry": "#viewer-retry"}, pad=(0, 0, 0, 0))
        await context.close()


PAGE_BLOCKS = {
    "header": ".topbar", "menus": ".header-menus", "actions": ".header-actions", "stage": "#stage",
    "headSlider": ".head-transparency-control", "hands": "#hand-control", "play": "#play-control", "views": ".view-bar",
    "intro": ".intro", "instruments": ".instrument-strip", "guide": "#guide",
}


async def capture_pages(browser, wanted, errors, shots):
    want = lambda shot_id: not wanted or shot_id in wanted
    if want("screen-map"):
        context, page = await new_page(browser, DESKTOP, 1, errors)
        await page.goto(APP_URL, wait_until="domcontentloaded")
        await ready(page)
        await frames(page)
        body = (await doc_rects(page, {"r": "body"}))["r"]
        shots["screen-map"] = await shoot_region(page, "screen-map", [0, 0, body[2], body[3]], 1, PAGE_BLOCKS, pad=(0, 0, 0, 0))
        await context.close()
    if want("screen-mobile"):
        context, page = await new_page(browser, PHONE, 1.5, errors)
        await page.goto(APP_URL, wait_until="domcontentloaded")
        await ready(page)
        await frames(page)
        body = (await doc_rects(page, {"r": "body"}))["r"]
        shots["screen-mobile"] = await shoot_region(
            page, "screen-mobile", [0, 0, body[2], body[3]], 1.5, PAGE_BLOCKS, pad=(0, 0, 0, 0), quality=76)
        await context.close()


def write_manifest(shots):
    ordered = {key: shots[key] for key in sorted(shots)}
    MANIFEST_JSON.write_text(json.dumps(ordered, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    lines = [
        "// Generated by scripts/capture_manual.py. Do not edit by hand; re-run the script instead.",
        "// Marks are element boxes [x, y, width, height] in image pixels; the manual draws its call-outs there.",
        f"export const STAGE_SIZE = Object.freeze({{width: {STAGE_PX[0]}, height: {STAGE_PX[1]}}})",
        f"export const SHOTS = Object.freeze({json.dumps(ordered, ensure_ascii=False, indent=1)})",
    ]
    MANIFEST_MJS.write_text("\n".join(lines) + "\n", encoding="utf-8")


def contact_sheet(shots):
    """One picture of every 3D shot with its id, for a quick look at the whole set."""
    ids = [key for key in sorted(shots) if (shots[key]["width"], shots[key]["height"]) == STAGE_PX]
    cell, columns = (480, 300), 4
    rows = (len(ids) + columns - 1) // columns
    sheet = Image.new("RGB", (cell[0] * columns, (cell[1] + 24) * rows), "white")
    draw = ImageDraw.Draw(sheet)
    for index, shot_id in enumerate(ids):
        image = Image.open(OUT / shots[shot_id]["file"]).convert("RGB").resize(cell)
        x, y = (index % columns) * cell[0], (index // columns) * (cell[1] + 24)
        sheet.paste(image, (x, y + 24))
        draw.text((x + 6, y + 6), shot_id, fill="black")
    target = Path(os.environ.get("HA_SHEET", "/tmp/manual-sheet.png"))
    sheet.save(target)
    print("contact sheet:", target)


async def main(only, sheet):
    OUT.mkdir(parents=True, exist_ok=True)
    shots = json.loads(MANIFEST_JSON.read_text(encoding="utf-8")) if MANIFEST_JSON.exists() else {}
    wanted = set(only)
    errors = []
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(executable_path=CHROMIUM, args=CHROMIUM_ARGS)
        await capture_stage(browser, wanted, errors, shots)
        await capture_ui(browser, wanted, errors, shots)
        await capture_failures(browser, wanted, errors, shots)
        await capture_pages(browser, wanted, errors, shots)
        await browser.close()
    if errors:
        sys.exit(f"page errors while capturing: {errors}")
    known = set(STAGE_SHOTS) | {key for key in shots if key.startswith(("ui-", "menu-", "screen-"))}
    for stale in [key for key in shots if key not in known]:
        shots.pop(stale)  # a shot that left the script also leaves the manifest
    for image in OUT.glob("*.webp"):
        if image.stem not in shots:
            print("unused image (remove it):", image.name)
    write_manifest(shots)
    if sheet:
        contact_sheet(shots)
    total = sum(item["bytes"] for item in shots.values())
    print(f"{len(shots)} images, {total / 1024:.0f} KB in total")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", default="", help="comma-separated image ids to redo")
    parser.add_argument("--sheet", action="store_true")
    args = parser.parse_args()
    asyncio.run(main([item for item in args.only.split(",") if item], args.sheet))
