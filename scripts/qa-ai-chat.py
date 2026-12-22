"""Run after npm run build:h5 and pip install playwright && playwright install chromium.

python scripts/qa-ai-chat.py [320 390 430]
Set CHAT_BROWSER to an existing Chromium executable to skip the browser install.
Every request is served from the H5 build or a synthetic fixture, including images.
"""
import base64
import os
import re
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "dist/build/h5"
OUT = ROOT / "artifacts/qa-ai-chat"
ORIGIN = "http://127.0.0.1:8087"
SIZES = {320: 640, 390: 844, 430: 932, 1366: 820}
SESSION = "test-chat-session"
# Scripted model tool calls. The user's text stays in the thread, while the
# image job receives a separate instruction and a single resolved source.
DRAWINGS = {
    "再来一张卡通图": ("original", "把上传的湖边落日照片改成卡通插画"),
    "换成水彩风格": ("previous", "将上一张插画改成水彩画"),
    "画一幅风景": ("new", "绘制一幅山川风景画"),
    "画一只猫": ("new", "绘制一只小猫"),
    "画一只兔子": ("new", "绘制一只白兔"),
    "画一只小狗": ("new", "绘制一只小狗"),
    "用上传的照片生成一张头像": ("original", "用上传的照片制作头像"),
    "把照片转成漫画": ("upload", "将附图转换为漫画"),
    "生成动漫图": ("upload", "将本次上传的照片改为动漫风格"),
    "萌萌的卡通图": ("upload", "把本次照片改为萌系卡通图"),
    "再给我生成卡通图": ("previous", "为上一张卡通插画绘制变体"),
    "让它俩在草地上击个掌，像童话书里那样": ("upload", "将照片中的两只小狗画成在草地上击掌的童话插画"),
}


class Chat:
    def __init__(self):
        self.thread = dict(id="test-id", title="测试对话", updatedAt=1000, messages=[])
        self.posts = []
        self.jobs = {}
        self.failures = []
        self.photo = None
        self.generated = None
        self.offline_polls = 0

    def respond(self, route):
        req = route.request
        path = unquote(urlsplit(req.url).path)
        try:
            if req.method == "OPTIONS":
                return route.fulfill(status=204, headers={"Access-Control-Allow-Origin": ORIGIN,
                    "Access-Control-Allow-Headers": "authorization,content-type",
                    "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS"})
            if path.startswith("/api/"):
                assert req.headers.get("authorization") == "Bearer " + SESSION
                if path.startswith("/api/ai-chat/images/"):
                    assert req.method == "GET" and urlsplit(req.url).query == "format=jpeg"
                    assert path.split("/")[-1] in self.jobs and self.generated
                    return route.fulfill(status=200, content_type="image/jpeg", body=self.generated,
                                         headers={"Access-Control-Allow-Origin": ORIGIN, "Cache-Control": "private, no-store"})
                status, data = self.api(path[5:], req.post_data_json if req.post_data else {})
                return route.fulfill(status=status, json=data, headers={"Access-Control-Allow-Origin": ORIGIN})
            assert req.method == "GET" and req.url.startswith(ORIGIN + "/")
            file = (SITE / (path.lstrip("/") or "index.html")).resolve()
            assert SITE in file.parents and file.is_file(), path
            return route.fulfill(path=file)
        except Exception as exc:
            self.failures.append((path, repr(exc)))
            route.abort()

    def api(self, path, body):
        if path == "ai-chat/settings":
            return 200, dict(configured=True, online=True, blocked=False, model="gpt-5.4", mediaLimit=2097152)
        if path == "ai-chat/models":
            return 200, {"models": ["gpt-5.4", "gpt-5.4-mini"]}
        if path == "ai-chat/threads":
            return 200, {"threads": [self.thread]}
        if path == "ai-chat/threads/test-id":
            return 200, self.thread
        if path.startswith("ai-chat/jobs/"):
            job = self.jobs[path.split("/")[-1]]
            job["polls"] += 1
            if self.offline_polls:
                self.offline_polls -= 1
                return 502, {}
            if job["error"]:
                return 402, {"code": "quota_exhausted"}
            if job["polls"] == 1:
                return 200, {"state": "pending"}
            return 200, {"state": "done", "thread": self.thread}
        if path != "ai-chat/send":
            return 200, {"me": {"id": "test", "nickname": "测试账号"}, "items": [],
                         "notifications": [], "health": {"offlineItemsSupported": True}}[path]
        self.posts.append(body)
        text = body["text"]
        if text == "断开测试":
            return 503, {"code": "relay_offline"}
        if text == "代理测试":
            return 503, {"code": "relay_proxy_unavailable"}
        if text == "频率测试":
            return 429, {"code": "rate_limited"}
        if body.get("image"):
            self.photo = body["image"]
            assert set(self.photo) == {"data", "mime"} and "referenceId" not in body
            assert self.photo["mime"] == "image/jpeg"
            assert base64.b64decode(self.photo["data"], validate=True).startswith(b"\xff\xd8\xff")
        question = dict(role="user", text=text, image=bool(body.get("image")), referenceId=body.get("referenceId"))
        if not body.get("draw"):
            assert not any(key in body for key in ("draw", "requestId", "async", "drawPrompt", "referenceId"))
            if text in DRAWINGS:
                source, prompt = DRAWINGS[text]
                assert body.get("autoDraw") is True
                assert ("image" in body) == (source == "upload")
                return 200, {"drawing": {"source": source, "prompt": prompt}}
            self.thread["messages"].extend([question, dict(role="assistant", text="这是湖边的落日。")])
            return 200, self.thread
        uid = body["requestId"]
        assert re.fullmatch(r"[A-Za-z0-9_-]{16,80}", uid) and body["async"]
        assert not body.get("autoDraw") and body["drawPrompt"] == DRAWINGS[text][1]
        if text == "把照片转成漫画":
            return 504, {}
        if uid not in self.jobs:
            self.jobs[uid] = {"polls": 0, "error": text == "画一只猫"}
            if not self.jobs[uid]["error"]:
                self.thread["messages"].extend([question, dict(role="assistant", text="已生成", generatedImage=uid)])
            if text == "画一只兔子":  # Server accepted the request but the response was lost.
                return 502, {}
        return 200, {"jobId": uid}


def check(browser, width):
    chat = Chat()
    context = browser.new_context(viewport={"width": width, "height": SIZES[width]}, accept_downloads=True,
                                  is_mobile=width < 768, has_touch=width < 768, service_workers="block")
    context.route("**/*", chat.respond)
    context.route_web_socket("**/*", lambda ws: ws.close())
    context.add_init_script(f"localStorage.setItem('session', '{SESSION}')")
    page = context.new_page()
    page.on("pageerror", lambda error: chat.failures.append(str(error)))
    page.set_default_timeout(9000)
    message = page.locator("textarea:visible").first
    images = page.locator(".generated-image")
    notice = page.locator(".notice-title")

    def control(label):
        return page.locator(f'[aria-label="{label}"]:visible').first

    def capture(name):
        page.screenshot(path=OUT / f"{width}-{name}.png", animations="disabled")
        assert not chat.failures, chat.failures
        assert page.evaluate("""() => document.documentElement.scrollWidth <= innerWidth + 1 &&
            [...document.querySelectorAll(':is(.uni-button,button,uni-button)[aria-label]')].every(el => {
                const b = el.getBoundingClientRect()
                return !b.width || (b.left >= -1 && b.right <= innerWidth + 1)
            })"""), name

    def expect_single_composer():
        expect(page.locator('[aria-label="改成卡通"],[aria-label="按图生成"]')).to_have_count(0)
        expect(control("发送消息")).to_be_in_viewport()

    def send(text):
        message.fill(text)
        expect_single_composer()
        control("发送消息").click()
        assert "单独计费" not in page.locator("body").inner_text()
        expect(page.locator(".uni-modal__bd,.draw-mode,.draw-photo")).to_have_count(0)

    def rendered(count):
        # Off-screen images release their URLs; only the newly visible result must be loaded.
        expect(images).to_have_count(count, timeout=10000)
        expect(images.last.locator(".actions")).to_be_visible()
        expect(images.last.locator(".picture")).to_be_in_viewport()
        expect(message).to_have_value("")

    def assert_tool_call(before, text, reference_id=None):
        assert len(chat.posts) == before + 2, "expected one model call and one image request"
        turn, body = chat.posts[before:]
        assert turn.get("autoDraw") is True and not turn.get("draw")
        assert body["draw"] is True and body["async"] is True
        assert turn["text"] == body["text"] == text
        assert turn["model"] == body["model"]
        assert turn["threadId"] == body["threadId"] == chat.thread["id"]
        source, prompt = DRAWINGS[text]
        assert body["drawPrompt"] == prompt
        if source == "previous":
            assert reference_id and body["referenceId"] == reference_id and "image" not in body
        elif source == "new":
            assert "image" not in body and "referenceId" not in body
        else:
            expected = turn["image"] if source == "upload" else chat.posts[0]["image"]
            assert body["image"] == expected and "referenceId" not in body
        return body["requestId"]

    def draw_once(text, *, reference_id=None, pending_capture=None):
        before, jobs, count = len(chat.posts), set(chat.jobs), images.count()
        send(text)
        expect(page.locator(".waiting")).to_contain_text("正在生成图片")
        if pending_capture:
            capture(pending_capture)
        rendered(count + 1)
        uid = assert_tool_call(before, text, reference_id)
        assert set(chat.jobs) - jobs == {uid} and chat.jobs[uid]["polls"] >= 2
        return uid

    try:
        page.goto(ORIGIN + "/#/pages/ai-chat/ai-chat")
        expect(control("我的模型")).to_contain_text("gpt-5.4")
        capture("welcome")
        control("模型设置").click()
        expect(page.locator(".choices")).to_be_visible()
        capture("settings")
        control("关闭").click()
        data, generated = page.evaluate("""() => {
            const canvas = document.createElement('canvas')
            const c = canvas.getContext('2d')
            c.fillStyle = '#ffe3ad'; c.fillRect(0,0,300,100)
            c.fillStyle = '#e97454'; c.beginPath(); c.arc(200,75,32,0,7); c.fill()
            c.fillStyle = '#688a9a'; c.fillRect(0,100,300,50)
            const output = document.createElement('canvas')
            output.width = 3840
            output.height = 2160
            output.getContext('2d').drawImage(canvas, 0, 0, output.width, output.height)
            return [canvas.toDataURL('image/png').split(',')[1], output.toDataURL('image/jpeg').split(',')[1]]
        }""")
        chat.generated = base64.b64decode(generated)

        def choose_photo():
            control("添加图片").click()
            with page.expect_file_chooser() as chooser:
                page.locator(".options").get_by_text("相册").first.click()
            chooser.value.set_files(dict(name="lake.png", mimeType="image/png", buffer=base64.b64decode(data)))
            expect(control("移除图片")).to_be_visible()
            expect_single_composer()

        choose_photo()
        send("这张照片里有什么？")
        expect(page.get_by_text("这是湖边的落日。").first).to_be_visible()
        assert len(chat.posts) == 1 and chat.photo and not chat.posts[-1].get("draw")
        lake = draw_once("再来一张卡通图", pending_capture="pending")
        with page.expect_download() as download:
            images.last.get_by_text("下载图片").first.click()
        assert download.value.path().read_bytes() == chat.generated
        draw_once("换成水彩风格", reference_id=lake)
        capture("follow-up")
        before = len(chat.posts)
        send("帮我生成一段绘画提示词")
        expect(message).to_have_value("")
        assert len(chat.posts) == before + 1
        assert not chat.posts[-1].get("draw") and not chat.posts[-1].get("image")
        draw_once("画一幅风景")
        for text, title, name in [("画一只猫", "OpenAI API 额度已用完", "quota"),
                                  ("断开测试", "电脑中转已断开", "offline"),
                                  ("代理测试", "电脑代理连接失败", "proxy"),
                                  ("频率测试", "请求过于频繁", "rate")]:
            before = len(chat.posts)
            send(text)
            expect(notice).to_have_text(title)
            expect(message).to_have_value(text)
            if name == "quota":
                assert_tool_call(before, text)
            else:
                assert len(chat.posts) == before + 1
            if name in ("offline", "proxy"):
                expect(page.locator(".model .dot.online")).to_have_count(int(name == "proxy"))
            capture(name)
            control("关闭提示").click()
        before, jobs = len(chat.posts), set(chat.jobs)
        send("画一只兔子")
        expect(notice).to_be_visible()
        rabbit = assert_tool_call(before, "画一只兔子")
        send("画一只兔子")
        rendered(4)
        assert len(chat.posts) == before + 3 and chat.posts[-1] == chat.posts[-2], "retry only the same draw POST"
        assert set(chat.jobs) - jobs == {rabbit}
        if width == 390:
            chat.offline_polls = 3
            before = len(chat.posts)
            send("画一只小狗")
            expect(notice).to_be_visible(timeout=11000)
            assert_tool_call(before, "画一只小狗")
            before = len(chat.posts)
            send("画一只小狗")
            rendered(5)
            assert len(chat.posts) == before, "retry must resume GET without a second POST"
            capture("recovered")
        images.first.scroll_into_view_if_needed()
        expect(images.first.locator(".picture")).to_be_in_viewport()
        capture("older")
        if width == 390:
            control("新对话").click()
            control("对话历史").click()
            page.locator(".sheet .title").filter(has_text="测试对话").click()
            expect(images).to_have_count(5)
            before = len(chat.posts)
            send("用上传的照片生成一张头像")
            expect(page.locator(".notice")).to_contain_text("重新选择")
            assert len(chat.posts) == before + 1 and chat.posts[-1]["autoDraw"] is True
            assert not chat.posts[-1].get("draw") and "image" not in chat.posts[-1]
            attempts = set()
            for _ in range(2):
                choose_photo()
                before = len(chat.posts)
                send("把照片转成漫画")
                expect(notice).to_be_visible()
                attempts.add(assert_tool_call(before, "把照片转成漫画"))
                expect(control("移除图片")).to_be_visible()
                control("移除图片").click()
            assert len(attempts) == 2, "replacing the upload must start a separate request"
            capture("replacement")
        # An explicit album upload must win even when this thread already has generated images.
        message.fill("")
        choose_photo()
        expect(message).to_have_value("")
        capture("album")
        assert page.locator(".photo").evaluate("""photo => {
            const thumb = photo.getBoundingClientRect()
            const hit = photo.querySelector('.remove-hit').getBoundingClientRect()
            const dot = photo.querySelector('.remove-dot').getBoundingClientRect()
            return hit.width >= 44 && hit.height >= 44 && dot.width <= 24 && dot.height <= 24 &&
                dot.left > thumb.left && dot.top >= thumb.top && dot.right <= thumb.right &&
                dot.bottom < thumb.bottom && Math.abs(hit.left + hit.width / 2 - dot.left - dot.width / 2) <= 1 &&
                Math.abs(hit.top + hit.height / 2 - dot.top - dot.height / 2) <= 1
        }""")
        control("移除图片").click()
        expect(page.locator(".photo")).to_have_count(0)
        choose_photo()
        draw_once("生成动漫图")
        capture("album-edit")

        before = len(chat.posts)
        choose_photo()
        message.fill("萌萌的卡通图")
        expect_single_composer()
        capture("cartoon")
        assert len(chat.posts) == before, "selecting a photo and typing should not send anything"
        cartoon = draw_once("萌萌的卡通图")
        draw_once("再给我生成卡通图", reference_id=cartoon)
        # A neutral caption should stay in chat even immediately after an image edit.
        caption = "暖色的光洒在草地上"
        choose_photo()
        before = len(chat.posts)
        send(caption)
        expect(message).to_have_value("")
        assert len(chat.posts) == before + 1 and not chat.posts[-1].get("draw")
        assert chat.posts[-1]["text"] == caption and chat.posts[-1]["image"]
        capture("photo-chat")
        choose_photo()
        draw_once("让它俩在草地上击个掌，像童话书里那样")
        capture("natural-edit")
        print(f"{width}px OK, {len(chat.posts)} POSTs, {len(chat.jobs)} image jobs", flush=True)
    except Exception:
        page.screenshot(path=OUT / f"{width}-failed.png")
        print(width, "fixture errors", chat.failures, flush=True)
        raise
    finally:
        context.close()


if __name__ == "__main__":
    if not (SITE / "index.html").is_file():
        sys.exit("Run npm run build:h5 first.")
    downloads = OUT / "downloads"
    downloads.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.getenv("CHAT_BROWSER"), downloads_path=downloads, headless=True)
        try:
            for width in (list(map(int, sys.argv[1:])) or [320, 390, 430]):
                check(browser, width)
        finally:
            browser.close()
