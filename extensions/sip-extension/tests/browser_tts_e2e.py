"""
[INPUT]: Chrome MV3 生产包、隔离 Chromium、本地文章和模拟 Web Speech 事件。
[OUTPUT]: 验证未配置服务的弹窗入口、手势重试、语言、倍速和停止。验证重载后选文、双语和再听一次。
[POS]: 只在临时浏览器的扩展内容脚本中模拟语音，不依赖操作系统音色或外部账号。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright
from reading_e2e import PAGE, QUOTE, set_settings
from selection_recovery_e2e import select

SPEECH = """
globalThis.events = [];
void Object.defineProperty(window, "speechSynthesis", {value: {
  speak(u) {
    events.push([u.text, u.lang, u.rate]);
    if (events.length === 1) u.onerror({error: "not-allowed"});
    else globalThis.current = u;
  },
  pause() { events.push("paused"); },
  resume() { events.push("resumed"); },
  cancel() { events.push("cancelled"); current.onend(); }
}});
"""


def run():
    folder = Path(os.getenv("SIP_EXT_PATH", Path(__file__).resolve().parents[1] / ".output/chrome-mv3"))
    evidence = Path(os.environ["SIP_EXT_EVIDENCE"])
    evidence.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory() as profile, sync_playwright() as pw:
        context = pw.chromium.launch_persistent_context(
            profile, channel="chromium", headless=True, locale="zh-CN", ignore_default_args=["--disable-extensions"],
            args=[f"--disable-extensions-except={folder}", f"--load-extension={folder}",
                  "--disable-background-networking", "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
        )
        context.set_default_timeout(7000)
        try:
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker", timeout=15000)
            base = worker.url.rsplit("/", 1)[0]
            set_settings(worker, "http://127.0.0.1:1", token="", voiceRate=1.25)
            popup = context.new_page()
            popup.set_viewport_size({"width": 360, "height": 640})
            page = context.new_page()
            url = "https://example.org/article"
            article = "<article><p>Hello from the browser!</p><p>你好，这是朗读测试。</p><p>Last sentence!</p></article>"
            page.route(url, lambda route: route.fulfill(content_type="text/html", body=PAGE.format(body=article)))
            page.goto(url)
            expect(page.get_by_role("button", name="Sip 快捷菜单")).to_be_visible()
            audit = context.new_cdp_session(page)
            worlds = []
            audit.on("Runtime.executionContextCreated", lambda event: worlds.append(event["context"]))
            audit.send("Runtime.enable")
            world = next(w["id"] for w in worlds if w["origin"] == base)

            def speech(expression):
                response = audit.send("Runtime.evaluate", {
                    "contextId": world, "expression": expression, "returnByValue": True,
                })
                assert "exceptionDetails" not in response, response
                return response["result"].get("value")

            def click(name):
                for _ in range(80):
                    nodes = audit.send("Accessibility.getFullAXTree")["nodes"]
                    for node in nodes:
                        if node["role"]["value"] == "button" and node.get("name", {}).get("value") == name:
                            box = audit.send("DOM.getBoxModel", {"backendNodeId": node["backendDOMNodeId"]})["model"]["border"]
                            page.mouse.click((box[0]+box[4])/2, (box[1]+box[5])/2)
                            return
                    page.wait_for_timeout(50)
                raise AssertionError(name)

            speech(SPEECH)
            page.bring_to_front()
            popup.goto(base + "/popup.html")
            button = popup.locator('[data-voice-action="page"]')
            expect(button).to_contain_text("浏览器")
            popup.screenshot(clip=popup.locator(".wrap").bounding_box(), path=evidence / "browser-popup.png")
            button.click()
            click("开始播放")
            click("暂停")
            click("继续")
            assert speech("events") == [["Hello from the browser!", "en", 1.25]] * 2 + ["paused", "resumed"], speech("events")
            speech("current.onend()")
            assert speech("events.at(-1)") == ["你好，这是朗读测试。", "zh-CN", 1.25]
            page.screenshot(path=evidence / "browser-reading.png")
            click("停止")
            assert speech("events.at(-1)") == "cancelled"
            options = context.new_page()
            options.goto(base + "/options.html#media")
            service = options.locator("#ttsService")
            service.select_option("browser")
            expect(service).to_have_value("browser")
            group = options.locator(".group").filter(has=service)
            group.evaluate('el => el.scrollIntoView({block: "center", behavior: "instant"})')
            options.screenshot(clip=group.bounding_box(), path=evidence / "browser-settings.png")
            options.reload()
            expect(service).to_have_value("browser")
            options.locator("#ttsConfigure").click()
            options.locator("#ttsProvider").select_option("azure")
            expect(options.locator("#ttsModel")).to_have_value("eastasia")
            options.locator(".tts-dialog").screenshot(path=evidence / "azure.png")
            page.bring_to_front()
            page.evaluate("""text => { document.querySelector("article").innerHTML = '<p id="quote"></p>';
              document.querySelector("#quote").textContent = text; }""", QUOTE)
            card = select(page, "#quote")
            card.get_by_role("button", name="内联朗读选文", exact=True).click()
            expect(card.locator(".tts-bar")).to_contain_text("浏览器")
            assert speech("events.at(-1)") == [QUOTE, "en", 1.25]
            speech("current.onend()")
            expect(card.locator(".tts-bar")).to_have_count(0)
            page.keyboard.press("Escape")
            page.evaluate("""() => { document.querySelector("article").innerHTML =
              '<p>Hello!</p><p class="sip-ext-tr">你好！</p>'; }""")
            worker.evaluate("""async () => {
              const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
              await chrome.tabs.sendMessage(tab.id,{type:'LOCAL_VOICE', action:'both',url:tab.url});
            }""")
            click("暂停")
            click("继续")
            speech("current.onend()")
            assert speech("events.at(-1)") == ["你好！", "zh-CN", 1.25]
            speech("current.onend()")
            click("再听一次")
            click("暂停")
            assert speech("events.at(-2)") == ["Hello!", "en", 1.25]
            click("停止")
            print("PASS browser popup, gesture retry, selection, bilingual reading, playback controls, preferences")
        finally:
            context.close()


if __name__ == "__main__":
    run()
