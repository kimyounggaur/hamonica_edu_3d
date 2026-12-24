"""Local, headless Chromium QA for the harmonica prototype.

Set HA_APP_URL to a running local server, optionally HA_QA_OUTPUT,
HA_CHROMIUM and HA_CHROMIUM_ARGS. Set HA_STANDALONE to check a built HTML via file:// without
network access. Requires Python Playwright and Pillow.
"""

import asyncio
import json
import os
import re
from pathlib import Path
import shlex
import shutil
import sys
import traceback

from PIL import Image, ImageChops, ImageStat
from playwright.async_api import async_playwright, expect


APP_URL = os.environ.get("HA_APP_URL", "http://127.0.0.1:4173")
OUTPUT = Path(os.environ.get("HA_QA_OUTPUT", "qa-output")).resolve()
CHROMIUM = os.environ.get("HA_CHROMIUM") or shutil.which("chromium")
# Extra browser flags, e.g. "--use-angle=swiftshader --enable-unsafe-swiftshader" on machines without a GPU.
CHROMIUM_ARGS = shlex.split(os.environ.get("HA_CHROMIUM_ARGS", ""))
STANDALONE = os.environ.get("HA_STANDALONE")
# 개발 중 일부만 돌릴 때: HA_ONLY="M0,V01" 처럼 사례 이름의 앞부분을 쉼표로 적는다.
ONLY = [name for name in os.environ.get("HA_ONLY", "").split(",") if name]
PRESETS = ("front", "back", "left", "right")
MODELS = {"diatonic": "compact-study", "chromatic": "slide-study"}


async def wait_ready(page, category="diatonic"):
    await expect(page.locator("#app")).to_have_attribute("data-load", "ready")
    # The head has files of its own and appears after the first paint; until then simple lips stand in.
    await expect(page.locator("#app")).to_have_attribute("data-face", re.compile("ready|error"))
    await expect(page.locator("#app")).to_have_attribute("data-model", MODELS[category])
    await expect(page.locator(f'[data-category="{category}"]')).to_have_attribute(
        "aria-pressed", "true"
    )


async def select_model(page, category):
    await page.locator(f'[data-category="{category}"]').click()
    await wait_ready(page, category)


async def open_menu(page, label):
    menu = page.locator(".header-menu").filter(has=page.get_by_text(label, exact=False)).first
    if await menu.get_attribute("open") is None:
        await menu.locator("summary").click()


async def select_position(page):
    await open_menu(page, "연주 위치")
    select = page.locator("#position")
    positions = await select.locator("option").evaluate_all(
        "(options) => options.map(o => o.value).filter(Boolean)"
    )
    assert positions, "model has no selectable demonstration position"
    await select.select_option(positions[len(positions) // 2])
    return await select.input_value()


async def set_transparency(page, value):
    await open_menu(page, "얼굴 투명도")
    slider = page.locator("#transparency")
    await slider.evaluate(
        """(el, value) => {
          el.value = String(value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }""",
        value,
    )
    await expect(page.locator("#transparency-value")).to_contain_text(f"{value}%")
    assert await page.locator("#head-transparency").input_value() == str(value)
    await expect(page.locator("#head-transparency-value")).to_contain_text(f"{value}%")


async def set_view(page, direction):
    button = page.locator(f'button[data-view="{direction}"]')
    await button.click()
    await expect(page.locator("#app")).to_have_attribute("data-view", direction)
    await expect(button).to_have_attribute("aria-pressed", "true")


async def show(page):
    await page.goto(APP_URL, wait_until="domcontentloaded")
    await wait_ready(page)
    await expect(page.locator("#viewer")).to_be_visible()
    await expect(page.locator("#fallback")).to_be_hidden()


async def wait_hands(page):
    """The hand asset loads after the first paint; its note leaves the loading text once the GPU has it."""
    await expect(page.locator("#hand-note")).not_to_contain_text("불러오는 중")
    await expect(page.locator('button[data-hand="hold"]')).to_be_enabled()


async def set_hand(page, mode):
    button = page.locator(f'button[data-hand="{mode}"]')
    await button.click()
    await expect(button).to_have_attribute("aria-pressed", "true")


async def set_range(page, selector, value):
    await page.locator(selector).evaluate(
        """(el, value) => {
          el.value = String(value);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }""",
        value,
    )


async def stage_shot(page, name):
    target = OUTPUT / f"{name}.png"
    await page.locator("#stage").screenshot(path=target)
    return target


def visual_difference(first, second):
    with Image.open(first) as first_image, Image.open(second) as second_image:
        width, height = first_image.size
        assert second_image.size == first_image.size
        crop = (int(width * .12), int(height * .17), int(width * .88), int(height * .83))
        pixels_a = first_image.convert("RGB").crop(crop)
        pixels_b = second_image.convert("RGB").crop(crop)
        difference = ImageChops.difference(pixels_a, pixels_b).convert("L")
        changed = sum(difference.histogram()[12:])
        return changed / (difference.width * difference.height)


def region_change(first, second, box):
    """Largest and mean colour difference inside a part of the stage, given as fractions (left, top, right, bottom)."""
    with Image.open(first) as first_image, Image.open(second) as second_image:
        width, height = first_image.size
        crop = tuple(round(part * side) for part, side in zip(box, (width, height, width, height)))
        difference = ImageChops.difference(*(image.convert("RGB").crop(crop) for image in (first_image, second_image)))
        extremes = [high for _, high in difference.getextrema()]
        return max(extremes), sum(ImageStat.Stat(difference).mean) / 3


async def matrix(page, device):
    await show(page)
    await wait_hands(page)
    # The grip can cover the face from some directions, so this matrix measures the head on its own.
    await set_hand(page, "hidden")
    frames = {}
    for category in MODELS:
        await select_model(page, category)
        await select_position(page)
        for direction in PRESETS:
            await set_view(page, direction)
            for value in (0, 50, 100):
                await set_transparency(page, value)
                await page.keyboard.press("Escape")  # the open menu would cover part of the stage
                await page.wait_for_timeout(80)
                target = OUTPUT / f"matrix-{device}-{category}-{direction}-{value:03}.png"
                await page.locator("#stage").screenshot(path=target)
                frames[category, direction, value] = target
    for category in MODELS:
        for direction in PRESETS:
            delta = visual_difference(frames[category, direction, 0], frames[category, direction, 100])
            assert delta > .01, f"{category} {direction}: rendered opacity delta {delta:.4f}"
    for direction in PRESETS:
        delta = visual_difference(frames["diatonic", direction, 100], frames["chromatic", direction, 100])
        assert delta > .005, f"{direction}: rendered model delta {delta:.4f}"
    await select_model(page, "diatonic")
    await select_position(page)
    await set_view(page, "right")
    await set_transparency(page, 60)
    await open_menu(page, "호흡 방향")
    await page.locator("#breath-blow").click()
    await page.screenshot(path=OUTPUT / f"overview-{device}.png", full_page=True)
    return "장면 캡처 24장, 중앙 장면 픽셀 비교로 0→100% 및 모델 전환의 실제 화면 차이 확인"


async def continuity(page):
    await show(page)
    position = await select_position(page)
    await set_transparency(page, 47)
    await open_menu(page, "호흡 방향")
    await page.locator("#breath-draw").click()

    async def check():
        assert await page.locator("#position").input_value() == position
        assert await page.locator("#transparency").input_value() == "47"
        await expect(page.locator("#breath-draw")).to_have_attribute("aria-pressed", "true")
        await expect(page.locator("#state-summary")).to_contain_text("47%")
        await expect(page.locator("#app")).to_have_attribute("data-model", "compact-study")

    for direction in PRESETS:
        await set_view(page, direction)
        await check()
    canvas = page.locator("#viewer")
    box = await canvas.bounding_box()
    assert box, "viewer has no bounding box"
    await page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    await page.mouse.down()
    await page.mouse.move(box["x"] + box["width"] * 0.65, box["y"] + box["height"] * 0.36, steps=7)
    await page.mouse.up()
    await expect(page.locator("#app")).to_have_attribute("data-view", "free")
    await check()
    await page.locator("#stage").screenshot(path=OUTPUT / "oblique-drag.png")
    await page.set_viewport_size({"width": 1000, "height": 700})
    await check()
    return "시점 네 번, 드래그, 리사이즈 뒤 위치·들숨·47% 유지"


async def hands(page):
    await show(page)
    await wait_hands(page)
    await set_view(page, "back")
    # Default: the grip is shown, with the opening slider live and the wah speed slider off.
    await expect(page.locator('button[data-hand="hold"]')).to_have_attribute("aria-pressed", "true")
    await expect(page.locator("#hand-status")).to_have_text("잡기")
    await expect(page.locator("#hand-openness")).to_be_enabled()
    await expect(page.locator("#hand-speed")).to_be_disabled()
    await expect(page.locator("#state-summary")).to_contain_text("손 동작 잡기")
    hold = await stage_shot(page, "hands-hold")

    await set_hand(page, "hidden")
    await expect(page.locator("#hand-openness")).to_be_disabled()
    await page.wait_for_timeout(500)
    hidden = await stage_shot(page, "hands-hidden")
    assert visual_difference(hold, hidden) > .04, "showing the hands must change the stage clearly"
    await set_hand(page, "hold")
    await page.wait_for_timeout(500)
    again = await stage_shot(page, "hands-hold-again")
    assert visual_difference(hold, again) < .01, "hide and show must return to the same picture"

    await set_hand(page, "open")
    await expect(page.locator("#hand-openness")).to_have_value("100")
    await page.wait_for_timeout(1200)
    opened = await stage_shot(page, "hands-open")
    assert visual_difference(hold, opened) > .01, "opening the cup must move the right hand"

    await set_range(page, "#hand-openness", 40)
    for mode in ("hidden", "hold", "open", "wah"):
        await expect(page.locator(f'button[data-hand="{mode}"]')).to_have_attribute("aria-pressed", "false")
    await expect(page.locator("#hand-status")).to_have_text("직접 조절")
    await expect(page.locator("#hand-openness-value")).to_have_text("40%")
    await page.wait_for_timeout(1200)
    half = await stage_shot(page, "hands-manual")
    assert visual_difference(hold, half) > .003 and visual_difference(opened, half) > .003

    await set_hand(page, "wah")
    await expect(page.locator("#hand-speed")).to_be_enabled()
    await expect(page.locator("#hand-openness")).to_be_disabled()
    await set_range(page, "#hand-speed", 2)
    await expect(page.locator("#hand-speed-value")).to_have_text("2.0배")
    moving = []
    for index in range(4):
        await page.wait_for_timeout(330)
        moving.append(await stage_shot(page, f"hands-wah-{index}"))
    delta = max(visual_difference(moving[i], moving[i + 1]) for i in range(3))
    assert delta > .003, f"wah must keep animating (largest frame change {delta:.4f})"

    # The head transparency slider and the view presets keep working with the hands on.
    await set_transparency(page, 70)
    await set_view(page, "left")
    await set_view(page, "front")
    await expect(page.locator("#hand-status")).to_have_text("와와")

    # Chromatic has no hand pose: the controls say so and the stage shows no hands.
    await select_model(page, "chromatic")
    for mode in ("hidden", "hold", "open", "wah"):
        await expect(page.locator(f'button[data-hand="{mode}"]')).to_be_disabled()
    await expect(page.locator("#hand-openness")).to_be_disabled()
    await expect(page.locator("#hand-speed")).to_be_disabled()
    await expect(page.locator("#hand-status")).to_have_text("사용 불가")
    await expect(page.locator("#hand-note")).to_contain_text("크로매틱")
    await select_model(page, "diatonic")
    await expect(page.locator('button[data-hand="wah"]')).to_have_attribute("aria-pressed", "true")
    await expect(page.locator("#hand-speed")).to_be_enabled()
    return "손 숨김/잡기/컵 열기/직접 조절/와와 전환과 슬라이더, 화면 변화, 크로매틱 비활성, 시점·투명도 공존"


async def assets(page, device):
    """Each device loads one hand model, the face with the picture of its skin in one size, and the other pictures, once."""
    paths = []
    page.on("request", lambda request: paths.append(request.url.partition("/assets/")[2]))
    await show(page)
    await wait_hands(page)
    used, other = ("hands-light.txt", "hands-pc.txt") if device == "mobile" else ("hands-pc.txt", "hands-light.txt")
    color, other_color = ("skin-color-small.webp", "skin-color.webp") if device == "mobile" else ("skin-color.webp", "skin-color-small.webp")
    expected = {f"hands/{used}", "hands/skin-color.jpg", "hands/skin-normal.jpg", "hands/skin-orm.jpg",
                "face/face.txt", f"face/{color}", "face/skin-kind.webp", "face/skin-detail.webp", "face/hair.webp"}
    loaded = sorted(path for path in paths if path)
    assert loaded == sorted(expected), loaded
    await expect(page.locator("#head-note")).to_be_hidden()
    return f"{device}: {used}, {color}와 나머지 얼굴·피부 파일을 한 번씩 요청, {other}와 {other_color}는 요청하지 않음"


async def missing_assets(page, context):
    """Without the face or the hands the rest of the scene stays usable and the page says what is missing."""
    await page.route("**/assets/face/face.txt", lambda route: route.abort())
    await show(page)
    await wait_hands(page)
    await expect(page.locator("#app")).to_have_attribute("data-face", "error")
    await expect(page.locator("#head-note")).to_be_visible()
    for control in ("#transparency", "#head-transparency", '[data-look="real"]', '[data-look="outline"]', '[data-look="hidden"]'):
        assert await page.locator(control).is_disabled(), f"{control} has nothing to change"
    await set_view(page, "back")
    held = await stage_shot(page, "missing-face-hold")
    await set_hand(page, "hidden")
    await page.wait_for_timeout(150)
    bare = await stage_shot(page, "missing-face-hidden")
    assert visual_difference(held, bare) > .04, "the hands still work without the face"

    other = await context.new_page()
    errors = []
    other.on("pageerror", lambda error: errors.append(str(error)))
    await other.route("**/assets/hands/*", lambda route: route.abort())
    await show(other)
    await expect(other.locator("#hand-note")).to_contain_text("불러오지 못했습니다")
    for mode in ("hidden", "hold", "open", "wah"):
        await expect(other.locator(f'button[data-hand="{mode}"]')).to_be_disabled()
    await expect(other.locator("#app")).to_have_attribute("data-face", "ready")
    await set_view(other, "back")
    await other.wait_for_timeout(150)
    outline = await stage_shot(other, "missing-hands")
    await set_view(other, "right")
    await other.wait_for_timeout(150)
    skin = await stage_shot(other, "missing-hands-side")
    await set_view(other, "back")
    await set_transparency(other, 100)
    await other.wait_for_timeout(150)
    lips = await stage_shot(other, "missing-hands-100")
    # The camera is as close as with the hands hidden, so the instrument matches the one of the other page without its face.
    # The stand-in lips are the simple ones, so only the ends of the instrument are compared.
    for side in ((.24, .42, .36, .58), (.64, .42, .76, .58)):
        assert region_change(bare, lips, side)[0] <= 2, "the same instrument in both pages"
    assert region_change(bare, lips, (.42, .35, .58, .65))[1] < 40, "lips around the same hole in both pages"
    assert region_change(outline, lips, (.3, .0, .7, .35))[0] > 12, "the outline of the face is there"
    assert region_change(skin, lips, (.0, .1, .4, .9))[1] > 40, "and from the side its skin"
    assert not errors, errors
    await other.close()
    return "얼굴 파일이 없으면 안내와 함께 슬라이더만 꺼지고, 손 파일이 없으면 가까운 구도로 얼굴·입술·하모니카를 계속 봄"


async def seven_holes(page, device):
    """Choosing a hole moves the player along the instrument; the instrument itself stays where it is on screen."""
    await show(page)
    await wait_hands(page)
    await set_hand(page, "hidden")
    await set_view(page, "back")
    options = await page.locator("#position option").evaluate_all("list => list.map(o => o.value).filter(Boolean)")
    assert len(options) == 7
    shots = {}
    for value in options:
        await page.locator("#position").evaluate(
            "(el, v) => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); }", value)
        for transparency in (0, 100):
            await set_range(page, "#head-transparency", transparency)
            await page.wait_for_timeout(120)
            shots[value, transparency] = await stage_shot(page, f"hole-{device}-{value}-{transparency:03}")
    first, last = options[0], options[-1]
    left, right = (.24, .42, .45, .58), (.55, .42, .76, .58)
    for near, far in zip(options, options[1:]):
        assert region_change(shots[near, 100], shots[far, 100], (.2, .3, .8, .7))[0] > 40, f"{near} and {far} look alike"
    assert region_change(shots[first, 100], shots[options[1], 100], right)[0] <= 2, "the instrument moved on screen"
    assert region_change(shots[last, 100], shots[options[-2], 100], left)[0] <= 2, "the instrument moved on screen"
    # From behind the player the eye is inside the head; its walls must not cover the holes far from the mouth.
    for value, side in ((first, right), (last, left)):
        largest, mean = region_change(shots[value, 0], shots[value, 100], side)
        assert mean < 4, f"{value}: the face covers the other holes (mean change {mean:.1f}, largest {largest})"
    return f"{device}: 구멍 7개를 고를 때마다 입술이 옮겨 가고 하모니카는 제자리, 후면에서 얼굴이 먼 구멍을 가리지 않음"


async def looks(page, device):
    """Skin, outline, hidden: the buttons and both sliders are one value, and from behind the skin gives way by itself."""
    await show(page)
    await wait_hands(page)
    await set_view(page, "right")
    shots = {}
    for look, value in (("outline", 50), ("hidden", 100), ("real", 0)):
        button = page.locator(f'button[data-look="{look}"]')
        await button.click()
        await expect(button).to_have_attribute("aria-pressed", "true")
        assert await page.locator('button[data-look][aria-pressed="true"]').count() == 1
        for slider in ("#transparency", "#head-transparency"):
            assert await page.locator(slider).input_value() == str(value)
        await page.wait_for_timeout(150)
        shots[look] = await stage_shot(page, f"look-{device}-{look}")
    face = (.05, .1, .5, .6)
    assert region_change(shots["real"], shots["hidden"], face)[1] > 25, "the skin covers the side of the picture"
    assert region_change(shots["outline"], shots["hidden"], face)[1] > 2, "the outline is thin, but there"
    assert region_change(shots["real"], shots["outline"], face)[1] > 20
    await set_range(page, "#head-transparency", 33)
    assert await page.locator('button[data-look][aria-pressed="true"]').count() == 0, "between two looks none is pressed"
    await expect(page.locator("#head-transparency")).to_have_attribute("aria-valuetext", "33%, 윤곽")
    await page.locator('button[data-look="real"]').click()
    await set_view(page, "back")
    await page.wait_for_timeout(150)
    behind = await stage_shot(page, f"look-{device}-behind")
    await page.locator('button[data-look="outline"]').click()
    await page.wait_for_timeout(150)
    assert visual_difference(behind, await stage_shot(page, f"look-{device}-behind-outline")) < .002, "from behind, skin and outline look the same"
    return f"{device}: 실사·윤곽·숨김 버튼과 두 슬라이더가 같은 값, 화면이 세 가지로 바뀌고 후면에서는 저절로 윤곽"


async def breath_and_rest(page):
    """The cheeks follow the breath, the lips go to the chosen hole, and between blinks the page draws nothing."""
    await page.add_init_script("""(() => { window.haFrames = 0; const ask = window.requestAnimationFrame;
      window.requestAnimationFrame = callback => { window.haFrames += 1; return ask.call(window, callback); }; })()""")
    await show(page)
    await wait_hands(page)
    await set_hand(page, "hidden")
    await set_view(page, "left")
    await page.wait_for_timeout(900)
    calm = await stage_shot(page, "breath-none")
    shots = {}
    for breath in ("blow", "draw"):
        await open_menu(page, "호흡 방향")
        await page.locator(f"#breath-{breath}").click()
        await page.keyboard.press("Escape")
        await page.wait_for_timeout(1800)
        shots[breath] = await stage_shot(page, f"breath-{breath}")
    cheek = (.55, .2, .95, .9)
    assert region_change(calm, shots["blow"], cheek)[0] > 8 and region_change(shots["blow"], shots["draw"], cheek)[0] > 12, "the cheeks move"
    # at most one blink can fall into this second; the page is at rest for most of it
    await page.evaluate("window.haFrames = 0")
    await page.wait_for_timeout(1000)
    frames = await page.evaluate("window.haFrames")
    assert frames < 40, f"{frames} pictures in a second without anything moving"
    # without a chosen hole the player waits with closed lips, away from the instrument
    await select_model(page, "chromatic")
    await page.wait_for_timeout(700)
    away = await stage_shot(page, "lips-away")
    await select_position(page)
    await page.keyboard.press("Escape")
    await page.wait_for_timeout(1500)
    held = await stage_shot(page, "lips-at-hole")
    assert region_change(away, held, (.4, .3, .8, .8))[1] > 6, "the lips go to the instrument"
    return f"날숨·들숨에 볼이 움직이고, 쉬는 1초 동안 {frames}번만 그리고, 위치를 고르면 입술이 하모니카로 옮겨 감"


async def race_and_recovery(page):
    counts = {"compact": 0, "slide": 0}
    phase = "normal"

    async def model_route(route):
        chromatic = "slide-study.json" in route.request.url
        key = "slide" if chromatic else "compact"
        counts[key] += 1
        if phase == "fail" and chromatic:
            await route.fulfill(status=503, body="offline fixture")
            return
        if phase == "invalid" and chromatic:
            await route.fulfill(status=200, content_type="application/json", body="{")
            return
        if phase == "race":
            await asyncio.sleep(0.35 if chromatic else 0.07)
        try:
            await route.continue_()
        except Exception:
            if phase != "race":
                raise
            # The app can abort this deliberately delayed, superseded request.

    await page.route("**/models/*.json", model_route)
    await show(page)
    await select_position(page)
    await set_transparency(page, 42)
    phase = "race"
    await page.evaluate(
        """async () => {
          for (let index = 0; index < 30; index += 1) {
            const category = index % 2 === 0 ? 'chromatic' : 'diatonic';
            document.querySelector(`[data-category="${category}"]`).click();
            await new Promise(resolve => setTimeout(resolve, 12));
          }
        }"""
    )
    await wait_ready(page)
    await page.wait_for_timeout(430)
    await wait_ready(page)
    assert await page.locator("#transparency").input_value() == "42"
    phase = "fail"
    await page.locator('[data-category="chromatic"]').click()
    await expect(page.locator("#app")).to_have_attribute("data-load", "error")
    await expect(page.locator("#model-retry")).to_be_visible()
    await expect(page.locator("#position")).to_be_disabled()
    await page.screenshot(path=OUTPUT / "error-model-load.png", full_page=True)
    phase = "invalid"
    await page.locator("#model-retry").click()
    await expect(page.locator("#app")).to_have_attribute("data-load", "error")
    phase = "normal"
    await page.locator("#model-retry").click()
    await wait_ready(page, "chromatic")
    assert await page.locator("#transparency").input_value() == "42"
    assert counts["slide"] >= 3
    return f"종류 버튼 30회, HTTP 503·JSON 파싱 오류·재시도 및 최신 선택 확인 ({counts})"


async def mobile_inputs(page, context):
    await show(page)
    await set_view(page, "front")
    canvas = page.locator("#viewer")
    assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    await canvas.scroll_into_view_if_needed()
    box = await canvas.bounding_box()
    assert box
    x = box["x"] + box["width"] / 2
    y = box["y"] + box["height"] / 2
    cdp = await context.new_cdp_session(page)
    await cdp.send("Input.dispatchTouchEvent", {"type": "touchStart", "touchPoints": [{"x": x, "y": y}]})
    for delta in (10, 20, 32, 50):
        await cdp.send("Input.dispatchTouchEvent", {
            "type": "touchMove", "touchPoints": [{"x": x + delta, "y": y - delta / 2}],
        })
    await cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    await expect(page.locator("#app")).to_have_attribute("data-view", "free")
    await set_view(page, "right")
    await open_menu(page, "얼굴 투명도")
    slider = page.locator("#transparency")
    await slider.scroll_into_view_if_needed()
    slider_box = await slider.bounding_box()
    assert slider_box
    prior_transparency = await slider.input_value()
    await page.touchscreen.tap(
        slider_box["x"] + slider_box["width"] * 0.74,
        slider_box["y"] + slider_box["height"] / 2,
    )
    assert await slider.input_value() != prior_transparency
    await expect(page.locator("#app")).to_have_attribute("data-view", "right")
    await page.set_viewport_size({"width": 780, "height": 360})
    assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    await expect(slider).to_be_visible()
    await page.screenshot(path=OUTPUT / "overview-mobile-landscape.png", full_page=True)
    await page.set_viewport_size({"width": 320, "height": 650})
    assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    await expect(slider).to_be_visible()
    return "360px 터치 회전·슬라이더 분리, 780×360 가로, 320px 가로 넘침 확인"


async def keyboard_and_semantics(page):
    await show(page)
    await page.keyboard.press("Tab")
    assert await page.evaluate(
        "() => document.activeElement && document.activeElement !== document.body"
    )
    await page.locator('[data-category="chromatic"]').focus()
    await page.keyboard.press("Space")
    await wait_ready(page, "chromatic")
    right = page.locator('button[data-view="right"]')
    await right.focus()
    await page.keyboard.press("Enter")
    await expect(page.locator("#app")).to_have_attribute("data-view", "right")
    await page.locator("#viewer").focus()
    await page.keyboard.press("ArrowLeft")
    await expect(page.locator("#app")).to_have_attribute("data-view", "free")
    await right.focus()
    await page.keyboard.press("Space")
    await expect(page.locator("#app")).to_have_attribute("data-view", "right")
    await open_menu(page, "얼굴 투명도")
    slider = page.locator("#transparency")
    await slider.focus()
    await page.keyboard.press("Home")
    assert await slider.input_value() == "0"
    await page.keyboard.press("End")
    assert await slider.input_value() == "100"
    await page.keyboard.press("ArrowLeft")
    assert int(await slider.input_value()) < 100
    await expect(page.locator("#app")).to_have_attribute("data-view", "right")
    await open_menu(page, "연주 위치")
    select = page.locator("#position")
    await select.focus()
    await page.keyboard.press("Home")
    await page.keyboard.press("ArrowDown")
    assert await select.input_value()
    await open_menu(page, "호흡 방향")
    blow = page.locator("#breath-blow")
    await blow.focus()
    await page.keyboard.press("Space")
    await expect(blow).to_have_attribute("aria-pressed", "true")
    await expect(page.locator("#note-label")).to_contain_text(re.compile("검증|설정"))
    await expect(page.locator("#learning-result")).to_contain_text(re.compile("검증|기구 상태"))
    await expect(page.locator("#state-summary")).to_contain_text("날숨")
    snapshot = await page.locator("body").aria_snapshot()
    assert "얼굴 투명도" in snapshot
    assert "정면" in snapshot and "날숨" in snapshot
    (OUTPUT / "accessibility-tree.txt").write_text(snapshot, encoding="utf-8")
    return "키보드 악기→시점→자유회전→투명도→위치→날숨, 접근성 트리 이름·상태"


async def first_screen(page, device):
    """The 3D scene is the first block below the header, so it has to start on the first screen."""
    await show(page)
    viewport = page.viewport_size
    scene = await page.locator("#viewer").bounding_box()
    intro = await page.locator(".intro").bounding_box()
    assert scene["y"] < intro["y"], "the 3D scene must come before the introduction"
    assert 0 <= scene["y"] < viewport["height"], "the 3D scene must start on the first screen"
    await page.screenshot(path=OUTPUT / f"first-screen-{device}.png")
    return f"첫 화면({device})에서 3D 장면이 소개보다 위에서 시작"


async def webgl_fallback(page, context):
    await page.add_init_script(
        """(() => {
          const original = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function(kind, options) {
            if (/^(experimental-)?webgl2?$/.test(kind)) return null;
            return original.call(this, kind, options);
          };
        })()"""
    )
    await page.goto(APP_URL, wait_until="domcontentloaded")
    await wait_ready(page)
    await expect(page.locator("#fallback")).to_be_visible()
    await select_position(page)
    await open_menu(page, "호흡 방향")
    await page.locator("#breath-draw").click()
    await expect(page.locator("#state-summary")).to_contain_text("들숨")
    await page.screenshot(path=OUTPUT / "error-webgl-unavailable.png", full_page=True)

    actual = await context.new_page()
    await show(actual)
    await wait_hands(actual)
    before = await stage_shot(actual, "webgl-before-loss")
    outcome = await actual.locator("#viewer").evaluate(
        """canvas => {
          const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
          const extension = gl?.getExtension('WEBGL_lose_context');
          if (!extension) return false;
          window.haLostContext = extension;
          extension.loseContext();
          return true;
        }"""
    )
    assert outcome, "WEBGL_lose_context extension is unavailable"
    await expect(actual.locator("#fallback")).to_be_visible()
    await actual.evaluate("window.haLostContext.restoreContext()")
    await expect(actual.locator("#fallback")).to_be_hidden()
    await actual.wait_for_timeout(500)
    after = await stage_shot(actual, "webgl-after-restore")
    assert visual_difference(before, after) < .01, "the scene and the hands must come back after a lost context"
    await actual.close()
    return "WebGL 미지원에서 텍스트 조작 유지, WEBGL_lose_context 손실·복구(손 포함 같은 화면)"



async def standalone_smoke(page, context):
    requests = []
    page.on("request", lambda request: requests.append(request.url))
    await page.goto(Path(STANDALONE).resolve().as_uri(), wait_until="domcontentloaded")
    await wait_ready(page)
    await expect(page.locator("#fallback")).to_be_hidden()
    await wait_hands(page)
    await set_view(page, "back")
    with_hands = await stage_shot(page, "offline-hands")
    await set_hand(page, "hidden")
    await page.wait_for_timeout(500)
    assert visual_difference(with_hands, await stage_shot(page, "offline-no-hands")) > .04, \
        "the embedded hand asset did not render offline"
    await set_hand(page, "hold")
    await set_view(page, "right")
    await select_position(page)
    await set_transparency(page, 100)
    first = OUTPUT / "offline-compact.png"
    await page.locator("#stage").screenshot(path=first)
    await select_model(page, "chromatic")
    await select_position(page)
    await expect(page.locator("#transparency-value")).to_contain_text("100%")
    await open_menu(page, "호흡 방향")
    await page.locator("#breath-draw").click()
    await expect(page.locator("#state-summary")).to_contain_text("들숨")
    second = OUTPUT / "offline-slide.png"
    await page.locator("#stage").screenshot(path=second)
    assert visual_difference(first, second) > .005, "offline model change produced no visible geometry change"
    assert not [url for url in requests if url.startswith(("http:", "https:"))], requests
    return "네트워크 오프라인 file:// 실행, 내장 손 모델 렌더링, 두 형상과 학습 조작, HTTP(S) 요청 없음"


CHAPTER_IDS = ("start", "screen", "basics", "scene", "views", "positions", "breath", "transparency",
               "hands", "instruments", "help", "lessons")


async def open_manual(page, chapter=None):
    await page.locator("#manual-open").click()
    await expect(page.locator("dialog.manual")).to_have_attribute("open", "")
    await expect(page.locator("#manual-chapter-title")).to_be_focused()
    if chapter:
        await go_chapter(page, chapter)


async def go_chapter(page, chapter):
    toggle = page.locator(".manual-toc-toggle")
    if await toggle.is_visible():
        await toggle.click()
    await page.locator(f'.manual-toc a[data-chapter="{chapter}"]').click()
    await expect(page.locator(".manual-toc a[aria-current]")).to_have_attribute("data-chapter", chapter)


async def manual_flow(page, device):
    """매뉴얼 열기·닫기·Esc·뒤로 가기·앞으로 가기와 초점 이동."""
    await show(page)
    start_length = await page.evaluate("history.length")
    await expect(page.locator("#manual-open")).to_be_visible()
    await open_manual(page)
    assert await page.evaluate("location.hash") == "#manual-start"
    assert await page.evaluate("document.documentElement.classList.contains('manual-open')")
    await page.screenshot(path=OUTPUT / f"manual-open-{device}.png")
    await page.keyboard.press("Escape")
    await expect(page.locator("dialog.manual")).not_to_have_attribute("open", "")
    await expect(page.locator("#manual-open")).to_be_focused()
    await page.wait_for_function("location.hash === ''")
    await page.wait_for_function(f"history.length <= {start_length + 1}")
    # 장 이동은 주소만 바꾸고, 뒤로 가기는 매뉴얼을 닫는다.
    await open_manual(page, "views")
    assert await page.evaluate("location.hash") == "#manual-views"
    await expect(page.locator("#manual-chapter-title")).to_have_text("관찰 방향")
    await page.go_back()
    await expect(page.locator("dialog.manual")).not_to_have_attribute("open", "")
    assert await page.evaluate("location.hash") == ""
    await expect(page.locator("#manual-open")).to_be_focused()
    await page.go_forward()
    await expect(page.locator("dialog.manual")).to_have_attribute("open", "")
    await expect(page.locator("#manual-chapter-title")).to_have_text("관찰 방향")
    # 다음 장 버튼, 닫기 버튼
    await page.locator(".pager-next").click()
    await expect(page.locator("#manual-chapter-title")).to_have_text("연주 위치")
    assert await page.evaluate("location.hash") == "#manual-positions"
    await page.locator(".manual-close").click()
    await expect(page.locator("dialog.manual")).not_to_have_attribute("open", "")
    await expect(page.locator("#manual-open")).to_be_focused()
    # 모달이라 Tab이 창 밖으로 나가지 않는다.
    await open_manual(page)
    for _ in range(30):
        await page.keyboard.press("Tab")
        # 맨 끝에서 Tab을 누르면 브라우저 주소창으로 나갈 수 있다(activeElement가 body). 뒤의 페이지로는 가면 안 된다.
        focus = await page.evaluate("""() => { const a = document.activeElement; return {ok: a === document.body || !!a.closest('dialog.manual'), tag: a.tagName, id: a.id, cls: String(a.className).slice(0, 40), body: a === document.body} }""")
        assert focus["ok"], f"초점이 매뉴얼 뒤의 페이지로 나갔습니다: {focus}"
    await page.keyboard.press("Escape")
    await expect(page.locator("dialog.manual")).not_to_have_attribute("open", "")
    return f"매뉴얼 열기/Esc/뒤로·앞으로/장 이동/닫기/초점 가둠({device})"


async def manual_reopen(page, _):
    """닫은 직후(뒤로 가기 보조 타이머가 끝나기 전) 다시 열어도 새로 연 매뉴얼이 닫히지 않는다."""
    await show(page)
    for how in ("Escape", "close-button", "Escape"):
        await open_manual(page)
        if how == "Escape":
            await page.keyboard.press("Escape")
        else:
            await page.locator(".manual-close").click()
        await expect(page.locator("dialog.manual")).not_to_have_attribute("open", "")
        await page.locator("#manual-open").click()
        await expect(page.locator("dialog.manual")).to_have_attribute("open", "")
        await page.wait_for_timeout(700)  # 보조 타이머(350ms)보다 길게 기다린다
        await expect(page.locator("dialog.manual")).to_have_attribute("open", "")
        assert await page.evaluate("location.hash") == "#manual-start"
        await page.keyboard.press("Escape")
        await expect(page.locator("dialog.manual")).not_to_have_attribute("open", "")
        await page.wait_for_function("location.hash === ''")
    return "닫은 직후 다시 열기를 세 번 반복해도 매뉴얼이 유지되고 주소 해시가 정리됨"


async def manual_deeplink(page, _):
    """#manual-장이름 주소로 열면 그 장이 열리고, 닫아도 페이지는 그대로이며 주소의 해시만 지워진다."""
    await page.goto(APP_URL + "#manual-positions", wait_until="domcontentloaded")
    await expect(page.locator("dialog.manual")).to_have_attribute("open", "")
    await expect(page.locator("#manual-chapter-title")).to_have_text("연주 위치")
    length = await page.evaluate("history.length")
    await page.locator(".manual-close").click()
    await expect(page.locator("dialog.manual")).not_to_have_attribute("open", "")
    await page.wait_for_function("location.hash === ''")
    assert await page.evaluate("history.length") == length, "닫기가 기록을 더했습니다"
    await wait_ready(page)
    await page.goto("about:blank")
    await page.goto(APP_URL + "#manual-nosuchchapter", wait_until="domcontentloaded")
    await expect(page.locator("dialog.manual")).to_have_attribute("open", "")
    await expect(page.locator("#manual-chapter-title")).to_have_text("시작하기")
    return "해시 주소로 열기, 닫을 때 기록 유지, 없는 장 이름은 첫 장"


async def manual_try(page, _):
    """'직접 해 보기'는 매뉴얼을 닫고 실제 컨트롤을 열거나 초점을 준다."""
    await show(page)
    await open_manual(page, "positions")
    await page.locator('.try-button[data-target="menu-position"]').click()
    await expect(page.locator("dialog.manual")).not_to_have_attribute("open", "")
    await expect(page.locator("#menu-position")).to_have_attribute("open", "")
    await expect(page.locator("#menu-position")).to_have_class(re.compile("manual-flash"))
    await expect(page.locator("#menu-position summary")).to_be_focused()
    await open_manual(page, "scene")
    await page.locator('.try-button[data-target="viewer"]').click()
    await expect(page.locator("dialog.manual")).not_to_have_attribute("open", "")
    await expect(page.locator("#viewer")).to_be_focused()
    await page.keyboard.press("ArrowLeft")
    await expect(page.locator("#view-status")).to_have_text("자유 시점")
    await open_manual(page, "hands")
    await page.locator('.try-button[data-target="hand-control"]').click()
    await expect(page.locator("#hand-control")).to_have_class(re.compile("manual-flash"))
    return "직접 해 보기: 메뉴 열기·강조, 3D 장면 포커스와 방향키, 손 동작 영역 강조"


async def manual_layout(page, device):
    """모든 장에서 가로 넘침이 없고 그림이 모두 불러와지며, 헤더 버튼이 잘리지 않는다."""
    await show(page)
    width = page.viewport_size["width"]
    header = await page.evaluate("""() => { const r = document.querySelector('#manual-open').getBoundingClientRect();
      return {right: r.right, left: r.left, scroll: document.documentElement.scrollWidth, vw: innerWidth} }""")
    assert header["right"] <= header["vw"] and header["left"] >= 0 and header["scroll"] <= header["vw"], header
    await open_manual(page)
    pictures = 0
    figures = 0
    for chapter in CHAPTER_IDS:
        await go_chapter(page, chapter)
        await page.evaluate("document.querySelectorAll('.manual-article img').forEach(img => { img.loading = 'eager' })")
        await page.wait_for_function("[...document.querySelectorAll('.manual-article img')].every(img => img.complete)")
        result = await page.evaluate("""() => { const a = document.querySelector('.manual-article');
          const imgs = [...a.querySelectorAll('img')];
          return {over: a.scrollWidth - a.clientWidth, doc: document.documentElement.scrollWidth - innerWidth,
                  broken: imgs.filter(i => !i.naturalWidth).map(i => i.dataset.shot), imgs: imgs.length,
                  figures: a.querySelectorAll('figure.fig').length,
                  smallSvg: [...a.querySelectorAll('svg.fig-svg')].filter(s => s.getBoundingClientRect().width < 280).length,
                  dialogOverflow: document.querySelector('dialog.manual').scrollHeight - document.querySelector('dialog.manual').clientHeight} }""")
        assert result["over"] <= 0 and result["doc"] <= 0, f"{chapter}: 가로 넘침 {result}"
        assert not result["broken"], f"{chapter}: 불러오지 못한 그림 {result['broken']}"
        assert result["smallSvg"] == 0, f"{chapter}: 너무 작은 도식"
        # 창 자체는 스크롤 가능한 넘침이 없어야 한다. 있으면 scrollIntoView·초점 이동이 창 전체를 밀어 올려
        # 아래쪽에 뒤의 페이지가 비쳐 보인다(좁은 화면의 숨김 표 머리글이 한때 그렇게 새어 나왔다).
        assert result["dialogOverflow"] <= 1, f"{chapter}: 창이 스크롤 가능합니다 ({result['dialogOverflow']}px)"
        shift = await page.evaluate("""() => { const d = document.querySelector('dialog.manual');
          const figs = document.querySelectorAll('.manual-article figure.fig'); figs[figs.length - 1].scrollIntoView({block: 'center'});
          return {top: d.scrollTop, frame: Math.round(document.querySelector('.manual-frame').getBoundingClientRect().top - d.getBoundingClientRect().top)} }""")
        assert shift["top"] == 0 and shift["frame"] == 0, f"{chapter}: 창이 밀렸습니다 {shift}"
        pictures += result["imgs"]
        figures += result["figures"]
    assert figures >= 50, f"삽화가 줄었습니다: {figures}"
    await page.screenshot(path=OUTPUT / f"manual-last-{device}-{width}.png")
    return f"{width}px: 12장 가로 넘침 없음, 삽화 {figures}개·사진 {pictures}장 모두 표시, 헤더 버튼 안 잘림"


async def manual_standalone(page, context):
    """file://로 연 단독 HTML에서도 매뉴얼이 열리고, 사진은 내장 data URL로 나오며 네트워크 요청이 없다."""
    requests = []
    page.on("request", lambda request: requests.append(request.url))
    await page.goto(Path(STANDALONE).resolve().as_uri(), wait_until="domcontentloaded")
    await wait_ready(page)
    await open_manual(page, "views")
    await page.wait_for_function("[...document.querySelectorAll('.manual-article img')].length === 5")
    await page.evaluate("document.querySelectorAll('.manual-article img').forEach(img => { img.loading = 'eager' })")
    await page.wait_for_function("[...document.querySelectorAll('.manual-article img')].every(img => img.complete && img.naturalWidth > 0)")
    sources = await page.evaluate("[...document.querySelectorAll('.manual-article img')].map(img => img.src.slice(0, 22))")
    assert all(src.startswith("data:image/webp;base64") for src in sources), sources
    await go_chapter(page, "instruments")
    await page.evaluate("document.querySelectorAll('.manual-article img').forEach(img => { img.loading = 'eager' })")
    await page.wait_for_function("[...document.querySelectorAll('.manual-article img')].every(img => img.complete && img.naturalWidth > 0)")
    await page.screenshot(path=OUTPUT / "manual-offline.png")
    await page.keyboard.press("Escape")
    await expect(page.locator("dialog.manual")).not_to_have_attribute("open", "")
    assert not [url for url in requests if url.startswith(("http:", "https:"))], requests
    return "file:// 단독 HTML에서 매뉴얼 열기, 내장 사진 표시, 닫기, HTTP(S) 요청 없음"


manual_flow_desktop = lambda page, _: manual_flow(page, "desktop")
manual_flow_mobile = lambda page, _: manual_flow(page, "mobile")
manual_layout_desktop = lambda page, _: manual_layout(page, "desktop")
manual_layout_mobile = lambda page, _: manual_layout(page, "mobile")


async def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    records = []
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(executable_path=CHROMIUM, args=CHROMIUM_ARGS)
        desktop = {"viewport": {"width": 1440, "height": 960}, "reduced_motion": "reduce"}
        desktop_motion = {**desktop, "reduced_motion": "no-preference"}
        mobile = {
            "viewport": {"width": 360, "height": 780}, "device_scale_factor": 2,
            "is_mobile": True, "has_touch": True, "reduced_motion": "reduce",
        }
        cases = [
            ("V01-Desktop", desktop, lambda page, _: matrix(page, "desktop")),
            ("V01-Mobile", mobile, lambda page, _: matrix(page, "mobile")),
            ("V02", desktop_motion, lambda page, _: continuity(page)),
            ("H13-Hands", desktop_motion, lambda page, _: hands(page)),
            ("F30-Looks-Desktop", desktop, lambda page, _: looks(page, "desktop")),
            ("F30-Looks-Mobile", mobile, lambda page, _: looks(page, "mobile")),
            ("F31-Breath", desktop_motion, lambda page, _: breath_and_rest(page)),
            ("H15-Assets-Desktop", desktop, lambda page, _: assets(page, "desktop")),
            ("H15-Assets-Mobile", mobile, lambda page, _: assets(page, "mobile")),
            ("H15-Missing", desktop, missing_assets),
            ("H16-Holes-Desktop", desktop, lambda page, _: seven_holes(page, "desktop")),
            ("H16-Holes-Mobile", mobile, lambda page, _: seven_holes(page, "mobile")),
            ("V03/V06-Model", desktop, lambda page, _: race_and_recovery(page)),
            ("T09/V04", mobile, mobile_inputs),
            ("T10/V05", desktop, lambda page, _: keyboard_and_semantics(page)),
            ("H14-First-Desktop", desktop, lambda page, _: first_screen(page, "desktop")),
            ("H14-First-Mobile", mobile, lambda page, _: first_screen(page, "mobile")),
            ("V06-WebGL", desktop, webgl_fallback),
            ("M01-Manual-Desktop", desktop, manual_flow_desktop),
            ("M01-Manual-Mobile", mobile, manual_flow_mobile),
            ("M01-Manual-Reopen", desktop, manual_reopen),
            ("M02-Manual-Deeplink", desktop, manual_deeplink),
            ("M03-Manual-Try", desktop, manual_try),
            ("M04-Layout-Desktop", desktop, manual_layout_desktop),
            ("M04-Layout-360", mobile, manual_layout_mobile),
            ("M04-Layout-320", {**mobile, "viewport": {"width": 320, "height": 640}}, manual_layout_mobile),
        ]
        if STANDALONE:
            cases.append(("Standalone", {**desktop, "offline": True}, standalone_smoke))
            cases.append(("M05-Manual-Standalone", {**desktop, "offline": True}, manual_standalone))
        for name, config, run in cases:
            if ONLY and not name.startswith(tuple(ONLY)):
                continue
            context = await browser.new_context(**config)
            page = await context.new_page()
            page.set_default_timeout(7000)
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            try:
                details = await run(page, context)
                assert not errors, errors
                record = {"id": name, "status": "통과", "detail": details}
            except Exception as error:
                await page.screenshot(
                    path=OUTPUT / f"failure-{name.replace('/', '-')}.png", full_page=True
                )
                own = [frame for frame in traceback.extract_tb(error.__traceback__) if frame.filename == __file__]
                where = f" [tests/browser_qa.py:{own[-1].lineno}]" if own else ""
                record = {"id": name, "status": "실패", "detail": (str(error) or repr(error)) + where}
            await context.close()
            records.append(record)
            print(f"{name} {record['status']} {record['detail']}", flush=True)
        report = {
            "browser": f"Chromium {browser.version}",
            "browser_mode": "headless",
            "automation": "Python Playwright, assertions + stage screenshot differences",
            "desktop": desktop,
            "mobile_emulation": mobile,
            "manual_visual_review": "separate from this automated report",
            "cases": records,
        }
        (OUTPUT / "browser-results.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        await browser.close()
    return any(record["status"] == "실패" for record in records)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
