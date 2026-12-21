"""CAS 登录逻辑（已弃用）。

前端主入口已切换为 SSO /platform/sso-login（见 platform.py:sso_login）。
以下代码保留备查，不再使用。

原功能：通过 CAS 验证码页面完成登录，支持 manual（两步走）和 ocr（自动识别）两种模式。
替代方案：sso_login() 通过 SSO 统一身份认证登录，无需验证码。

---

import base64
import secrets
import time

from app.config import settings

_CAPTCHA_SESSION_TTL = 300  # 验证码会话有效期（秒），超时需重新初始化

# 内存态验证码会话：session_key -> Playwright 句柄（init 阶段暂存，submit 阶段消费后销毁）。
# MVP 单实例进程内即可；多实例部署时应迁移到 Redis 等共享存储。
_captcha_sessions: dict[str, dict] = {}


async def _submit_login(page, username: str) -> list[dict]:
    \"\"\"点击登录按钮并等待跳转，返回完整 Cookie 对象列表。

    仅完成 CAS 认证并导出 cookies，不导航到 VE 课程平台。
    课程同步由 sync_courses_from_ve() 单独完成。
    \"\"\"

    dialog_text = ""

    async def _on_dialog(dialog):
        nonlocal dialog_text
        dialog_text = dialog.message
        await dialog.dismiss()

    page.on("dialog", _on_dialog)

    await page.click('button:has-text("登录")')
    try:
        await page.wait_for_url("**/mis.bjtu.edu.cn/home/**", timeout=10000)
    except Exception:
        from app.core.exceptions import AppError

        if dialog_text:
            raise AppError(code="CAS_LOGIN_FAILED", message=dialog_text, status_code=400)

        error_text = await page.evaluate(
            \"\"\"() => {
                const body = document.body.innerText || '';
                const patterns = [
                    /验证码[^\\\\n]{0,20}/,
                    /密码[^\\\\n]{0,20}错误/,
                    /用户名[^\\\\n]{0,20}错误/,
                    /账号[^\\\\n]{0,20}错误/,
                    /登录失败[^\\\\n]{0,20}/,
                    /错误[^\\\\n]{0,30}/,
                ];
                for (const p of patterns) {
                    const m = body.match(p);
                    if (m) return m[0];
                }
                return '';
            }\"\"\"
        )
        raise AppError(
            code="CAS_LOGIN_FAILED",
            message=error_text or "登录失败，请检查账号密码和验证码",
            status_code=400,
        )

    user_id = int(username)
    cookies = await page.context.cookies()
    return cookies, user_id


async def _recognize_captcha(page, attempts: int = 3) -> str:
    \"\"\"截图验证码并用 ddddocr 识别；识别失败则点击验证码刷新后重试。\"\"\"
    try:
        import ddddocr
    except ImportError as exc:
        raise RuntimeError("OCR 模式需安装 ddddocr：pip install ddddocr") from exc

    ocr = ddddocr.DdddOcr(show_ad=False)
    for _ in range(attempts):
        captcha_img = await page.query_selector('img[alt="captcha"]')
        if captcha_img is None:
            raise RuntimeError("CAS 页面未找到验证码图片")
        code = ocr.classification(await captcha_img.screenshot())
        if code:
            return code
        await captcha_img.click()  # 识别失败刷新验证码
        await page.wait_for_timeout(500)
    return ""


async def init_cas_captcha() -> tuple[str, str]:
    \"\"\"打开 CAS 登录页并截图验证码，返回 (captcha_image_base64, session_key)。

    manual 模式第一步：仅打开页面抓取验证码图片，不填写账号密码。
    账号密码与验证码在 submit_cas_captcha 一次性提交。
    \"\"\"
    from playwright.async_api import async_playwright

    p = await async_playwright().start()
    browser = None
    try:
        browser = await p.chromium.launch(
            headless=True,
            args=["--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage"],
        )
        page = await browser.new_page()
        await page.goto(settings.platform_cas_login_url, wait_until="domcontentloaded")

        captcha_img = await page.query_selector('img[alt="captcha"]')
        if captcha_img is None:
            raise RuntimeError("CAS 页面未找到验证码图片")
        png = await captcha_img.screenshot()

        session_key = secrets.token_urlsafe(32)
        _captcha_sessions[session_key] = {
            "p": p,
            "browser": browser,
            "page": page,
            "created_at": time.monotonic(),
        }
        return base64.b64encode(png).decode(), session_key
    except Exception:
        if browser is not None:
            await browser.close()
        await p.stop()
        raise


async def submit_cas_captcha(
    session_key: str, username: str, password: str, captcha_code: str
) -> tuple[list[dict], int]:
    \"\"\"用 session_key 恢复页面，填入账号密码与验证码完成登录。

    返回 (完整 Cookie 对象列表, user_id)。

    manual 模式第二步：消费 init_cas_captcha 返回的 session_key，
    一次性填入账号、密码、验证码后提交登录。仅完成 CAS 认证，不加载课程。
    \"\"\"
    session = _captcha_sessions.pop(session_key, None)
    expired = (
        session is not None
        and time.monotonic() - session["created_at"] > _CAPTCHA_SESSION_TTL
    )
    if session is None or expired:
        if session is not None:
            await session["browser"].close()
            await session["p"].stop()
        raise RuntimeError("验证码会话不存在或已过期，请重新初始化")

    p = session["p"]
    browser = session["browser"]
    page = session["page"]
    try:
        if not username or not password:
            raise RuntimeError("CAS 用户名/密码未提供")
        if not captcha_code:
            raise RuntimeError("验证码不能为空")
        await page.fill('#id_loginname', username)
        await page.fill('#id_password', password)
        await page.fill('#id_captcha_1', captcha_code)
        return await _submit_login(page, username)
    finally:
        await browser.close()
        await p.stop()


async def cas_login(
    username: str = "",
    password: str = "",
    captcha_code: str | None = None,
    session_key: str | None = None,
) -> tuple[list[dict], int]:
    \"\"\"CAS 登录，返回 (完整 Cookie 对象列表, user_id) 供后续复用。

    凭证优先取参数，其次回退 settings.platform_username/password（后台自动登录）。
    验证码策略：
    - manual（MVP 默认）：配合 init_cas_captcha/submit_cas_captcha 两步走，
      或直接传入 captcha_code 一次性完成登录。
    - ocr：截图后 ddddocr 自动识别（失败重试 3 次）。
    Cookie 有效期由 PLATFORM_COOKIE_TTL 控制，过期需重新登录。
    \"\"\"
    username = username or settings.platform_username
    password = password or settings.platform_password
    if not username or not password:
        raise RuntimeError("CAS 用户名/密码未提供")

    if session_key:
        return await submit_cas_captcha(session_key, username, password, captcha_code or "")

    try:
        from playwright.async_api import async_playwright
    except ImportError as exc:
        raise RuntimeError(
            "未安装 Playwright，请执行 uv add playwright"
            " && uv run playwright install chromium"
        ) from exc

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            headless=True,
            args=["--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage"],
        )
        try:
            page = await browser.new_page()
            await page.goto(settings.platform_cas_login_url, wait_until="domcontentloaded")
            await page.fill('#id_loginname', username)
            await page.fill('#id_password', password)

            if settings.platform_captcha_mode == "ocr":
                captcha_code = await _recognize_captcha(page)
            if captcha_code:
                await page.fill('#id_captcha_1', captcha_code)

            return await _submit_login(page, username)
        finally:
            await browser.close()
"""
