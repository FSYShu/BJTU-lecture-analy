"""北交大课程平台对接客户端。

对接 docs/01-platform-feasibility-analysis.md 中的 API 1/2/3/6 与 CAS 登录。
- CAS 登录需 Playwright（可选依赖：uv add playwright && uv run playwright install chromium）
- 登录成功后导出 Cookie 给 httpx.AsyncClient 复用，后续 API 与视频下载共用会话
- 视频服务器 lmt5.bjtu.edu.cn:8880 的 m3u8/.ts 无需认证，直接 200

对应需求：FR-17 回放列表读取 / FR-18 批量视频拉取 / FR-19 格式兼容。
"""

from __future__ import annotations

import asyncio
import functools
import time

import httpx2 as httpx
from loguru import logger

from app.config import settings
from app.core.exceptions import ExternalAPIError
from app.integrations.circuit_breaker import breaker

_TEACH_CALENDAR = "/back/rp/common/teachCalendar.shtml"
_QXKT = "/webservices/qxkt.shtml"

# 熔断器全局实例从 circuit_breaker 模块导入，此处保留旧变量名兼容
_circuit_open_until = 0.0  # 已废弃，由 breaker 管理
_CIRCUIT_COOLDOWN = 30


def _handle_platform_errors(fn):
    """统一捕获 httpx 网络异常，转为 ExternalAPIError；含熔断机制避免疯狂重试。

    熔断期间静默拒绝（不产生日志），网站依靠数据库缓存维持功能。
    cookie 过期（302 重定向 / 401 / 403 / JSON 解析失败）不触发熔断，
    而是抛 COOKIES_EXPIRED 提示用户重新登录。
    """

    @functools.wraps(fn)
    async def wrapper(*args, **kwargs):
        if not breaker.allow_request():
            # 熔断中：静默拒绝，不记日志
            raise ExternalAPIError(
                code="PLATFORM_UNREACHABLE",
                message="课程平台不可访问（熔断中）",
            )
        try:
            result = await fn(*args, **kwargs)
            breaker.record_success()
            return result
        except ExternalAPIError:
            raise
        except httpx.TimeoutException as exc:
            breaker.record_timeout()
            raise ExternalAPIError(
                code="PLATFORM_UNREACHABLE",
                message=f"课程平台响应超时：{type(exc).__name__}",
            ) from exc
        except httpx.TransportError as exc:
            breaker.record_connection_error()
            raise ExternalAPIError(
                code="PLATFORM_UNREACHABLE",
                message=f"课程平台不可访问：{type(exc).__name__}",
            ) from exc
        except httpx.HTTPStatusError as exc:
            status = exc.response.status_code
            if status in (401, 403):
                raise ExternalAPIError(
                    code="COOKIES_EXPIRED",
                    message="平台登录已过期，请重新登录",
                ) from exc
            raise ExternalAPIError(
                code="PLATFORM_HTTP_ERROR",
                message=f"课程平台返回 HTTP {status}",
            ) from exc
        except ValueError as exc:
            # json.JSONDecodeError 是 ValueError 子类
            # cookie 过期后平台返回 302 重定向或 HTML 登录页，resp.json() 解析失败
            raise ExternalAPIError(
                code="COOKIES_EXPIRED",
                message="平台登录已过期，请重新登录",
            ) from exc

    return wrapper


def _client(cookies: dict | None = None) -> httpx.AsyncClient:
    async def _detect_cookie_expired(response: httpx.Response):
        """httpx event hook：检测 cookie 过期（302 重定向到登录页 / 401 / 403）。"""
        if response.status_code in (301, 302, 303, 307, 308):
            raise ExternalAPIError(
                code="COOKIES_EXPIRED",
                message="平台登录已过期，请重新登录",
            )
        if response.status_code in (401, 403):
            raise ExternalAPIError(
                code="COOKIES_EXPIRED",
                message="平台登录已过期，请重新登录",
            )

    return httpx.AsyncClient(
        base_url=settings.platform_base_url,
        cookies=cookies,
        timeout=settings.platform_request_timeout,
        event_hooks={"response": [_detect_cookie_expired]},
    )


def _cookies_to_dict(cookies: list[dict]) -> dict[str, str]:
    """将完整 cookie 对象列表转为 {name: value} 字典，供 httpx 使用。"""
    return {c["name"]: c["value"] for c in cookies}


def _compute_duration_sec(class_begin_time: str | None, class_end_time: str | None) -> int | None:
    """从 classBeginTime 和 classEndTime 计算课次时长（秒）。

    时间格式如 "2026-09-07 10:30:00"，用 datetime.fromisoformat 解析后取差值。
    """
    if not class_begin_time or not class_end_time:
        return None
    try:
        from datetime import datetime

        begin = datetime.fromisoformat(class_begin_time)
        end = datetime.fromisoformat(class_end_time)
        return int((end - begin).total_seconds())
    except (ValueError, TypeError):
        return None


async def sso_login(username: str, password: str) -> list[dict]:
    """SSO 统一身份认证登录（无验证码），返回完整 Cookie 对象列表。

    访问 mis.bjtu.edu.cn 自动重定向到 sso.bjtu.edu.cn 登录页，
    使用页面 sm2 库加密密码；若 sm2 库未加载则重试等待。
    不调用 doLogin()（避免 config.sm2 依赖），直接填写表单提交。
    登录成功后重定向回 mis.bjtu.edu.cn，导出 cookies。
    """

    try:
        from playwright.async_api import async_playwright
    except ImportError as exc:
        raise RuntimeError(
            "未安装 Playwright，请执行 uv add playwright && uv run playwright install chromium"
        ) from exc

    if not username or not password:
        raise RuntimeError("SSO 账号/密码未提供")

    _SM2_MAX_RETRIES = 3
    _SM2_WAIT_TIMEOUT = 10000  # 每次等待 sm2 库加载的超时（毫秒）

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            headless=True,
            args=["--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage"],
        )
        page = None
        try:
            page = await browser.new_page()
            logger.info("[platform] SSO 登录：访问 {}", settings.platform_sso_login_url)
            try:
                await page.goto(
                    settings.platform_sso_login_url, wait_until="domcontentloaded", timeout=30000
                )
            except Exception as exc:
                from app.core.exceptions import AppError

                logger.warning("[platform] SSO 登录：页面加载失败：{}", type(exc).__name__)
                raise AppError(
                    code="PLATFORM_UNREACHABLE",
                    message="课程平台不可访问，请稍后重试",
                    status_code=502,
                ) from exc
            logger.info("[platform] SSO 登录：已跳转到 {}", page.url)

            # 等待登录表单存在于 DOM（表单容器 visibility:hidden，不能等 visible）
            try:
                await page.wait_for_selector(
                    "#loginForm input[name='username']",
                    state="attached",
                    timeout=10000,
                )
            except Exception as exc:
                from app.core.exceptions import AppError

                logger.warning("[platform] SSO 登录：登录表单未出现：{}", type(exc).__name__)
                raise AppError(
                    code="PLATFORM_UNREACHABLE",
                    message="课程平台不可访问，请稍后重试",
                    status_code=502,
                ) from exc

            # 从页面提取 SM2 公钥（config.sm2 或内联 ssoConfig JSON）
            public_key = await page.evaluate(
                """() => {
                    if (window.config?.sm2?.publicKey) return window.config.sm2.publicKey;
                    for (const script of document.querySelectorAll('script:not([src])')) {
                        const m = script.textContent.match(
                            /"sm2"\\s*:\\s*\\{[^}]*"publicKey"\\s*:\\s*"([^"]+)"/
                        );
                        if (m) return m[1];
                    }
                    return null;
                }"""
            )
            if not public_key:
                raise RuntimeError("SSO 登录：无法从页面提取 SM2 公钥")

            # 等待页面 sm2 库加载，最多重试 _SM2_MAX_RETRIES 次
            sm2_ready = False
            for attempt in range(1, _SM2_MAX_RETRIES + 1):
                try:
                    await page.wait_for_function(
                        "typeof sm2 !== 'undefined' && typeof sm2.encrypt === 'function'",
                        timeout=_SM2_WAIT_TIMEOUT,
                    )
                    sm2_ready = True
                    logger.info("[platform] SSO 登录：页面 sm2 库已加载（第 {} 次尝试）", attempt)
                    break
                except Exception:
                    logger.warning(
                        "[platform] SSO 登录：第 {} 次等待 sm2 库超时，{}",
                        attempt,
                        "重新加载页面重试" if attempt < _SM2_MAX_RETRIES else "已达最大重试次数",
                    )
                    if attempt < _SM2_MAX_RETRIES:
                        await page.reload(wait_until="domcontentloaded", timeout=30000)
                        await page.wait_for_selector(
                            "#loginForm input[name='username']", state="attached", timeout=10000
                        )

            if not sm2_ready:
                raise RuntimeError("SSO 登录：页面 sm2 库多次重试后仍未加载，请检查网络或页面状态")

            # 用页面 sm2.encrypt 加密（格式与服务器完全兼容）
            await page.evaluate(
                """(args) => {
                    const encryptedPassword = sm2.encrypt(args[1], args[2]);
                    const form = document.getElementById('loginForm');
                    form.querySelector("input[name='username']").value = args[0];
                    form.querySelector("input[name='password']").value = encryptedPassword;
                    form.querySelector("input[name='loginType']").value = 'username_password';
                    form.querySelector("input[name='submit']").click();
                }""",
                [username, password, public_key],
            )
            logger.info("[platform] SSO 登录：页面 sm2 加密完成，已提交表单")

            try:
                await page.wait_for_function(
                    "() => window.location.hostname === 'mis.bjtu.edu.cn'",
                    timeout=15000,
                )
                logger.info("[platform] SSO 登录成功，当前 URL: {}", page.url)
            except Exception:
                from app.core.exceptions import AppError

                error_text = await page.evaluate(
                    """() => {
                        if (typeof error !== 'undefined' && error) {
                            if (typeof error === 'string') return error;
                            if (error.msg) return String(error.msg);
                            if (error.message) return String(error.message);
                            try { return JSON.stringify(error); } catch(e) { return String(error); }
                        }
                        const body = document.body.innerText || '';
                        const patterns = [
                            /密码[^\\n]{0,20}错误/,
                            /用户名[^\\n]{0,20}错误/,
                            /账号[^\\n]{0,20}错误/,
                            /登录失败[^\\n]{0,20}/,
                            /错误[^\\n]{0,30}/,
                        ];
                        for (const p of patterns) {
                            const m = body.match(p);
                            if (m) return m[0];
                        }
                        return '';
                    }"""
                )
                logger.warning(
                    "[platform] SSO 登录失败: error_text={}, url={}", error_text, page.url
                )
                raise AppError(
                    code="SSO_LOGIN_FAILED",
                    message=str(error_text) if error_text else "登录失败，请检查账号密码",
                    status_code=400,
                ) from None

            cookies = await page.context.cookies()
            return cookies
        finally:
            if page is not None:
                try:
                    await page.close()
                except Exception:
                    pass
            try:
                await browser.close()
            except Exception:
                logger.warning("[platform] browser.close() 失败", exc_info=True)


def _is_login_page(url: str) -> bool:
    """检测 URL 是否为 SSO 登录页（cookie 过期后被重定向到这里）。"""
    return settings.platform_sso_login_url in url


async def sync_courses_from_ve(cookies: list[dict]) -> tuple[list[dict], list[dict], int | None]:
    """用已存的 cookies 重新打开浏览器，导航到 VE 课程平台并提取课程列表。

    登录后异步调用：设置 cookies（保留原始 domain）到浏览器 context，
    访问 mis /module/module/28/ 触发 SSO 跳转获取 VE session，
    等待 .courseItem DOM 渲染后提取课程数据。
    随后用 httpx 调 API 1/2 获取每门课程的回放列表（含 teacherName、duration_sec、video_url）。
    返回 (课程列表, 更新后的完整 cookies, VE 内部用户 ID)。
    """
    from app.core.exceptions import AppError

    try:
        from playwright.async_api import async_playwright
    except ImportError as exc:
        raise RuntimeError(
            "未安装 Playwright，请执行 uv add playwright && uv run playwright install chromium"
        ) from exc

    courses: list[dict] = []
    updated_cookies: list[dict] = cookies
    ve_user_id: int | None = None

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            headless=True,
            args=["--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage"],
        )
        context = None
        page = None
        try:
            context = await browser.new_context()
            await context.add_cookies(cookies)
            page = await context.new_page()

            _MAX_NAV_RETRIES = 2
            for _attempt in range(_MAX_NAV_RETRIES + 1):
                try:
                    await page.goto(
                        "https://mis.bjtu.edu.cn/module/module/28/",
                        wait_until="domcontentloaded",
                        timeout=30000,
                    )
                except Exception:
                    if _attempt < _MAX_NAV_RETRIES:
                        logger.warning(
                            "[platform] 导航 MIS 入口超时（第 {} 次），重试", _attempt + 1
                        )
                        continue
                    raise AppError(
                        code="PLATFORM_TIMEOUT",
                        message="平台响应超时，请稍后重试",
                        status_code=504,
                    ) from None

                logger.info(
                    "[platform] 同步课程：通过 mis 课程平台入口跳转，当前 URL: {}", page.url
                )

                # cookie 过期检测：页面被重定向到 SSO 登录页
                if _is_login_page(page.url):
                    raise AppError(
                        code="COOKIES_EXPIRED",
                        message="平台登录已过期，请重新登录",
                        status_code=401,
                    )

                # VE session 过期检测：页面被重定向到 Timeout.jsp
                if "Timeout.jsp" in page.url:
                    if _attempt < _MAX_NAV_RETRIES:
                        logger.warning(
                            "[platform] VE session 过期（第 {} 次），重新获取 session", _attempt + 1
                        )
                        continue
                    logger.warning("[platform] VE session 过期，重试已耗尽，课程列表可能为空")
                    break

                # 等待课程列表渲染
                try:
                    await page.wait_for_selector(".courseItem", timeout=10000)
                except Exception:
                    logger.warning("[platform] 等待 .courseItem 超时，课程列表可能未渲染")
                    if _attempt < _MAX_NAV_RETRIES:
                        logger.info("[platform] 尝试重新导航获取课程列表")
                        continue
                break

            courses = await page.evaluate(
                """() => Array.from(document.querySelectorAll('.courseItem')).map(el => {
                    const onclick = el.getAttribute('onclick') || '';
                    const match = onclick.match(/goPage\\('(\\d+)','([^']+)','([^']+)','([^']+)'\\)/);
                    const texts = el.querySelectorAll('.course-text');
                    return {
                        cId: match ? parseInt(match[1]) : 0,
                        courseId: match ? match[2] : '',
                        courseName: texts[0] ? (texts[0].getAttribute('title') || texts[0].textContent.trim()) : '',
                        xkhId: match ? match[3] : '',
                        xqCode: match ? match[4] : '',
                    };
                })"""
            )
            logger.info("[platform] 从 VE 页面 DOM 提取 {} 门课程", len(courses))
            if courses:
                logger.info("[platform] 前 3 门: {}", courses[:3])

            updated_cookies = await context.cookies()

            ve_user_id = await _extract_user_id_from_page(page)
            if ve_user_id:
                logger.info("[platform] 同步课程时提取到 ve_user_id={}", ve_user_id)
        finally:
            if page is not None:
                try:
                    await page.close()
                except Exception:
                    pass
            if context is not None:
                try:
                    await context.close()
                except Exception:
                    pass
            try:
                await browser.close()
            except Exception:
                logger.warning("[platform] browser.close() 失败", exc_info=True)

    cookie_dict = _cookies_to_dict(updated_cookies)
    sem = asyncio.Semaphore(5)

    stream_fail_count = 0
    stream_total = 0

    async def _fetch_replay_stream(r: dict) -> dict:
        nonlocal stream_fail_count, stream_total
        duration_sec = _compute_duration_sec(r.get("classBeginTime"), r.get("classEndTime"))
        video_url = None
        if ve_user_id:
            stream_total += 1
            try:
                async with sem:
                    stream_map = await get_stream_map(cookie_dict, r["id"], ve_user_id)
                video_url = stream_map.get("teaStreamHlsUrl") or stream_map.get("stuStreamHlsUrl")
            except Exception as e:
                stream_fail_count += 1
                logger.warning(
                    "[platform] 获取视频流失败: courseSchedId={}, error={}", r.get("id"), e
                )
        return {**r, "duration_sec": duration_sec, "video_url": video_url}

    for course in courses:
        c_id = course.get("cId")
        if not c_id:
            course["teacher_name"] = None
            course["replays"] = []
            continue
        try:
            replays = await list_replay_courses(cookie_dict, c_id)
            if replays:
                course["teacher_name"] = replays[0].get("teacherName")
            else:
                course["teacher_name"] = None
            enhanced = await asyncio.gather(
                *[_fetch_replay_stream(r) for r in replays],
                return_exceptions=True,
            )
            course["replays"] = [r for r in enhanced if not isinstance(r, Exception)]
            logger.info("[platform] 课程 cId={} 获取 {} 个回放", c_id, len(course["replays"]))
        except Exception as e:
            logger.warning("[platform] 获取回放列表失败: cId={}, error={}", c_id, e)
            course["teacher_name"] = None
            course["replays"] = []

    if stream_total > 0 and stream_fail_count == stream_total:
        logger.warning(
            "[platform] ve_user_id={} 导致所有视频流获取失败（{}/{}），"
            "可能是学号而非 VE 内部 ID，弃用",
            ve_user_id,
            stream_fail_count,
            stream_total,
        )
        ve_user_id = None

    if not ve_user_id:
        first_replay = None
        first_course_c_id = None
        for course in courses:
            if course.get("replays"):
                first_replay = course["replays"][0]
                first_course_c_id = course.get("cId")
                break
        if first_replay and first_course_c_id:
            try:
                logger.info("[platform] ve_user_id 缺失，通过浏览器方式提取")
                stream_map, extracted_uid = await get_stream_map_via_browser(
                    updated_cookies, first_replay["id"], None, first_course_c_id
                )
                if extracted_uid:
                    ve_user_id = extracted_uid
                    logger.info("[platform] 通过浏览器方式提取到 ve_user_id={}", ve_user_id)
                    first_replay["video_url"] = stream_map.get("teaStreamHlsUrl") or stream_map.get(
                        "stuStreamHlsUrl"
                    )

                    async def _refetch(r: dict):
                        try:
                            async with sem:
                                sm = await get_stream_map(cookie_dict, r["id"], ve_user_id)
                            r["video_url"] = sm.get("teaStreamHlsUrl") or sm.get("stuStreamHlsUrl")
                        except Exception as e:
                            logger.warning(
                                "[platform] 重新获取视频流失败: courseSchedId={}, error={}",
                                r.get("id"),
                                e,
                            )

                    refetch_tasks = []
                    for course in courses:
                        for r in course.get("replays", []):
                            if r.get("video_url") is None and r is not first_replay:
                                refetch_tasks.append(_refetch(r))
                    if refetch_tasks:
                        await asyncio.gather(*refetch_tasks, return_exceptions=True)
            except Exception as e:
                logger.warning("[platform] 通过浏览器方式提取 ve_user_id 失败: {}", e)

    return courses, updated_cookies, ve_user_id


async def get_stream_map_via_browser(
    cookies: list[dict],
    course_sched_id: int,
    ve_user_id: int | None = None,
    platform_c_id: int | None = None,
) -> tuple[dict, int | None]:
    """用 Playwright 浏览器获取视频流地址（API 2）。

    返回 (streamMap, extracted_user_id)。extracted_user_id 为从页面提取的
    VE 内部用户 ID，调用方可持久化以避免重复提取。

    策略 1（优先）：通过 UI 点击导航到回放项，拦截平台自己发出的 API 2 请求响应。
    策略 2（fallback）：若已知 ve_user_id，直接调 API 2。
    """
    from app.core.exceptions import AppError

    # 策略 0：已知 ve_user_id 时直接走 HTTP API 2，无需浏览器。
    if ve_user_id:
        try:
            stream_map = await get_stream_map(
                _cookies_to_dict(cookies), course_sched_id, ve_user_id
            )
            if stream_map:
                logger.info("[platform] API 2 直连成功: user_id={}", ve_user_id)
                return stream_map, None
        except Exception as e:
            logger.warning("[platform] API 2 直连失败: {}，尝试浏览器方式", e)
        ve_user_id = None

    try:
        from playwright.async_api import async_playwright
    except ImportError as exc:
        raise RuntimeError("未安装 Playwright") from exc

    if platform_c_id:
        try:
            result, extracted_uid = await _get_stream_map_via_ui(
                cookies, platform_c_id, course_sched_id
            )
            if result:
                return result, extracted_uid
            logger.warning("[platform] UI 点击方式未获取到 streamMap，回退到直接调用")
        except Exception as e:
            logger.warning("[platform] UI 点击方式失败: {}，回退到直接调用", e)

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            headless=True,
            args=["--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage"],
        )
        context = None
        page = None
        try:
            context = await browser.new_context()
            await context.add_cookies(cookies)
            page = await context.new_page()

            try:
                await page.goto(
                    "https://mis.bjtu.edu.cn/module/module/28/",
                    wait_until="domcontentloaded",
                    timeout=15000,
                )
            except Exception:
                current_url = page.url
                if "sso.bjtu.edu.cn" in current_url or "cas.bjtu.edu.cn" in current_url:
                    raise AppError(
                        code="COOKIES_EXPIRED",
                        message="平台登录已过期，请重新登录",
                        status_code=401,
                    ) from None
                raise
            try:
                await page.wait_for_selector(".courseItem", timeout=10000)
            except Exception:
                pass

            extracted_uid = None
            if not ve_user_id:
                ve_user_id = await _extract_user_id_from_page(page)
                if ve_user_id:
                    logger.info("[platform] 从课程平台页面提取到 ve_user_id={}", ve_user_id)
                    extracted_uid = ve_user_id

            if not ve_user_id:
                raise AppError(
                    code="NO_VE_USER_ID",
                    message="未能提取平台用户 ID，请重新登录",
                    status_code=400,
                )

            api_url = (
                f"{settings.platform_base_url}{_TEACH_CALENDAR}"
                f"?method=toDisplyCourseSchedDetail"
                f"&courseSchedId={course_sched_id}"
                f"&userLevel=1&userId={ve_user_id}"
            )
            logger.info("[platform] API 2 via browser goto: {}", api_url)

            resp = await page.goto(api_url, wait_until="domcontentloaded", timeout=15000)
            body = await resp.text()
            import json as _json

            data = _json.loads(body)
            logger.info(
                "[platform] API 2 响应 keys: {}",
                list(data.keys()) if isinstance(data, dict) else "not dict",
            )

            if "res" not in data:
                logger.error("[platform] API 2 响应异常: {}", data)
                from app.core.exceptions import ExternalAPIError

                raise ExternalAPIError(
                    code="PLATFORM_STREAM_ERROR",
                    message=f"平台返回异常: {data.get('message', '未知错误')}",
                )
            return data["res"]["streamMap"], extracted_uid
        finally:
            if page is not None:
                try:
                    await page.close()
                except Exception:
                    pass
            if context is not None:
                try:
                    await context.close()
                except Exception:
                    pass
            try:
                await browser.close()
            except Exception:
                logger.warning("[platform] browser.close() 失败", exc_info=True)


async def _get_stream_map_via_ui(
    cookies: list[dict], platform_c_id: int, course_sched_id: int
) -> tuple[dict | None, int | None]:
    """通过 UI 导航获取 streamMap，让平台 JavaScript 自己处理 userId。

    返回 (streamMap, extracted_user_id)。

    课程平台 → 点击课程项 → 课程详情页 → 提取 newModuleGoTo 参数 →
    直接 goto 视频回放 URL → 等待回放列表加载 → 点击回放项 →
    拦截 API 2 响应 → 返回 streamMap。
    """
    import asyncio
    import json as _json

    try:
        from playwright.async_api import async_playwright
    except ImportError as exc:
        raise RuntimeError("未安装 Playwright") from exc

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            headless=True,
            args=["--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage"],
        )
        detail_page = None
        try:
            context = await browser.new_context()
            await context.add_cookies(cookies)
            page = await context.new_page()

            await page.goto(
                "https://mis.bjtu.edu.cn/module/module/28/",
                wait_until="domcontentloaded",
                timeout=20000,
            )
            # cookie 过期检测
            if _is_login_page(page.url):
                from app.core.exceptions import AppError

                raise AppError(
                    code="COOKIES_EXPIRED",
                    message="平台登录已过期，请重新登录",
                    status_code=401,
                ) from None
            try:
                await page.wait_for_selector(".courseItem", timeout=10000)
            except Exception:
                logger.warning("[platform] UI 模式: .courseItem 未找到")
                return None, None

            course_items = await page.query_selector_all(".courseItem")
            target_item = None
            for item in course_items:
                onclick = await item.get_attribute("onclick") or ""
                if f"'{platform_c_id}'" in onclick:
                    target_item = item
                    break

            if target_item is None:
                logger.warning("[platform] UI 模式: 未找到 cId={} 的课程项", platform_c_id)
                return None, None

            logger.info("[platform] UI 模式: 点击课程项 cId={}", platform_c_id)
            async with context.expect_page(timeout=15000) as new_page_info:
                await target_item.click()
            detail_page = await new_page_info.value
            await detail_page.wait_for_load_state("domcontentloaded")
            logger.info("[platform] UI 模式: 详情页 URL={}", detail_page.url[:120])

            nav_params = await detail_page.evaluate(
                """() => {
                    let replayCourseToPage = null;
                    const menuItems = document.querySelectorAll('[onclick]');
                    for (const el of menuItems) {
                        const onclick = el.getAttribute('onclick') || '';
                        const text = (el.textContent || '').trim();
                        if (text === '视频回放') {
                            const m = onclick.match(/courseToPage=(\\d+)/);
                            if (m) replayCourseToPage = m[1];
                        }
                    }
                    const scripts = document.querySelectorAll('script');
                    for (const s of scripts) {
                        const text = s.textContent || '';
                        if (text.includes('newModuleGoTo')) {
                            const courseId = (text.match(/courseId\\s*=\\s*['"]([^'"]+)/) || [])[1];
                            const cId = (text.match(/\\bcId\\s*=\\s*['"]([^'"]+)/) || [])[1];
                            const xkhId = (text.match(/xkhId\\s*=\\s*['"]([^'"]+)/) || [])[1];
                            const xqCode = (text.match(/xqCode\\s*=\\s*['"]([^'"]+)/) || [])[1];
                            const teacherId = (text.match(/teacherId\\s*=\\s*['"]([^'"]+)/) || [])[1];
                            if (courseId && cId) {
                                return {courseId, cId, xkhId, xqCode, teacherId, replayCourseToPage: replayCourseToPage || '10480'};
                            }
                        }
                    }
                    return null;
                }"""
            )

            if not nav_params:
                logger.warning("[platform] UI 模式: 未能从 newModuleGoTo 提取导航参数")
                await detail_page.close()
                return None, None

            logger.info("[platform] UI 模式: 提取到导航参数: {}", nav_params)

            replay_url = (
                f"http://123.121.147.7:88/ve/back/coursePlatform/coursePlatform.shtml"
                f"?method=toCoursePlatform"
                f"&courseToPage={nav_params.get('replayCourseToPage', '10480')}"
                f"&courseId={nav_params['courseId']}&dataSource=1"
                f"&cId={nav_params['cId']}"
            )
            if nav_params.get("xkhId"):
                replay_url += f"&xkhId={nav_params['xkhId']}"
            if nav_params.get("xqCode"):
                replay_url += f"&xqCode={nav_params['xqCode']}"
            if nav_params.get("teacherId"):
                replay_url += f"&teacherId={nav_params['teacherId']}"

            logger.info("[platform] UI 模式: 直接导航到视频回放页: {}", replay_url[:120])

            api2_response_data = None

            async def _on_response(response):
                nonlocal api2_response_data
                if "toDisplyCourseSchedDetail" in response.url:
                    try:
                        body = await response.text()
                        api2_response_data = _json.loads(body)
                        logger.info(
                            "[platform] UI 模式: 拦截到 API 2 响应, keys={}",
                            list(api2_response_data.keys())
                            if isinstance(api2_response_data, dict)
                            else "N/A",
                        )
                    except Exception:
                        pass

            detail_page.on("response", _on_response)

            await detail_page.goto(replay_url, wait_until="domcontentloaded", timeout=20000)
            await asyncio.sleep(3)
            logger.info("[platform] UI 模式: 回放页加载完成, URL={}", detail_page.url[:120])

            page_title = await detail_page.title()
            logger.info("[platform] UI 模式: 回放页标题: {}", page_title)

            teacher_id_str = nav_params.get("teacherId", "")
            extracted_user_id = await detail_page.evaluate(
                """(teacherIdStr) => {
                    const scripts = document.querySelectorAll('script');
                    const allText = Array.from(scripts).map(s => s.textContent || '').join('\\n');

                    // Strategy 1: match userId: 'NNNNNN' (ajax data pattern in getScheInfo)
                    const ajaxMatches = [...allText.matchAll(/userId\\s*:\\s*['"](\\d{4,10})/g)];
                    const candidates = ajaxMatches.map(m => m[1]).filter(v => v !== teacherIdStr);

                    if (candidates.length > 0) {
                        // Pick the most frequent candidate
                        const counts = {};
                        for (const v of candidates) counts[v] = (counts[v] || 0) + 1;
                        const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
                        return parseInt(best);
                    }

                    // Strategy 2: any userId pattern, exclude teacherId
                    const generalMatches = [...allText.matchAll(/userId['"]?\\s*[:=]\\s*['"]?(\\d{4,10})/g)];
                    const generalCandidates = generalMatches.map(m => m[1]).filter(v => v !== teacherIdStr);
                    if (generalCandidates.length > 0) {
                        const counts = {};
                        for (const v of generalCandidates) counts[v] = (counts[v] || 0) + 1;
                        const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
                        return parseInt(best);
                    }
                    return null;
                }""",
                teacher_id_str,
            )
            if extracted_user_id:
                logger.info("[platform] UI 模式: 从回放页 JS 提取到 userId={}", extracted_user_id)

            if extracted_user_id:
                api_url = (
                    f"{settings.platform_base_url}{_TEACH_CALENDAR}"
                    f"?method=toDisplyCourseSchedDetail"
                    f"&courseSchedId={course_sched_id}"
                    f"&userLevel=1&userId={extracted_user_id}"
                )
                logger.info("[platform] UI 模式: 直接调 API 2: {}", api_url[:120])
                resp = await detail_page.goto(api_url, wait_until="domcontentloaded", timeout=15000)
                body = await resp.text()
                data = _json.loads(body)
                logger.info(
                    "[platform] UI 模式: API 2 响应 keys: {}",
                    list(data.keys()) if isinstance(data, dict) else "N/A",
                )
                if "res" in data:
                    stream_map = data["res"]["streamMap"]
                    logger.info(
                        "[platform] UI 模式: 成功获取 streamMap, keys={}", list(stream_map.keys())
                    )
                    await detail_page.close()
                    return stream_map, extracted_user_id
                else:
                    logger.error("[platform] UI 模式: API 2 响应异常: {}", data)

            logger.info("[platform] UI 模式: 尝试通过点击回放项拦截 API 2 响应")
            try:
                await detail_page.goto(replay_url, wait_until="domcontentloaded", timeout=20000)
                await detail_page.wait_for_selector(".teachingCalendarItem", timeout=15000)
                logger.info("[platform] UI 模式: 回放列表已渲染")
            except Exception:
                # cookie 过期时平台可能重定向到 SSO 登录页，也可能返回"会话结束"页面
                if _is_login_page(detail_page.url):
                    from app.core.exceptions import AppError

                    raise AppError(
                        code="COOKIES_EXPIRED",
                        message="平台登录已过期，请重新登录",
                        status_code=401,
                    ) from None
                page_title = await detail_page.title()
                if "会话结束" in page_title or "登录" in page_title:
                    from app.core.exceptions import AppError

                    raise AppError(
                        code="COOKIES_EXPIRED",
                        message="平台登录已过期，请重新登录",
                        status_code=401,
                    ) from None
                logger.warning("[platform] UI 模式: 等待 .teachingCalendarItem 超时")
                await detail_page.close()
                return None, None

            api2_response_data = None

            async def _on_response2(response):
                nonlocal api2_response_data
                if "toDisplyCourseSchedDetail" in response.url:
                    try:
                        body = await response.text()
                        api2_response_data = _json.loads(body)
                        logger.info(
                            "[platform] UI 模式: 拦截到 API 2 响应, keys={}",
                            list(api2_response_data.keys())
                            if isinstance(api2_response_data, dict)
                            else "N/A",
                        )
                    except Exception:
                        pass

            detail_page.on("response", _on_response2)

            target_selector = f"#sched_{course_sched_id}"
            target_el = await detail_page.query_selector(target_selector)
            if target_el:
                logger.info("[platform] UI 模式: 点击回放项 #{}", target_selector)
                await target_el.click()
            else:
                logger.warning("[platform] UI 模式: 未找到 {}，点击第一个回放项", target_selector)
                first_item = await detail_page.query_selector(".teachingCalendarItem")
                if first_item:
                    await first_item.click()
                else:
                    await detail_page.close()
                    return None, None

            for _ in range(30):
                if api2_response_data is not None:
                    break
                await asyncio.sleep(0.5)

            await detail_page.close()

            if api2_response_data is None:
                logger.warning("[platform] UI 模式: 未拦截到 API 2 响应")
                return None, None

            if "res" not in api2_response_data:
                logger.error("[platform] UI 模式: API 2 响应异常: {}", api2_response_data)
                return None, None

            stream_map = api2_response_data["res"]["streamMap"]
            logger.info("[platform] UI 模式: 成功获取 streamMap, keys={}", list(stream_map.keys()))
            return stream_map, extracted_user_id
        finally:
            if detail_page is not None:
                try:
                    await detail_page.close()
                except Exception:
                    pass
            try:
                await page.close()
            except Exception:
                pass
            try:
                await context.close()
            except Exception:
                pass
            try:
                await browser.close()
            except Exception:
                logger.warning("[platform] browser.close() 失败", exc_info=True)


async def _extract_user_id_from_page(page) -> int | None:
    """从回放页 AJAX 请求中提取 VE 平台内部用户 ID。

    只有平台自己发出的 AJAX 请求中的 userId 才是可靠的 VE 内部 ID。
    URL 参数、window 全局变量、cookies、localStorage、script 标签等位置
    可能包含学号而非 VE 内部 ID，不可靠，已移除。
    """
    detail_page = None
    try:
        course_items = await page.query_selector_all(".courseItem")
        if not course_items:
            logger.warning("[platform] 课程列表页未找到 .courseItem")
            return None

        async with page.context.expect_page(timeout=15000) as new_page_info:
            await course_items[0].click()
        detail_page = await new_page_info.value
        await detail_page.wait_for_load_state("domcontentloaded")
        logger.info("[platform] 打开课程详情页: {}", detail_page.url[:100])

        ve_user_id = await _extract_user_id_from_replay_page(detail_page)
        if ve_user_id:
            logger.info("[platform] 从回放页 AJAX 拦截到 ve_user_id={}", ve_user_id)

        return ve_user_id
    except Exception as e:
        logger.warning("[platform] 提取 ve_user_id 失败: {}", e)
        return None
    finally:
        if detail_page is not None:
            try:
                await detail_page.close()
            except Exception:
                pass


async def _extract_user_id_from_replay_page(detail_page) -> int | None:
    """在课程详情页点击"视频回放"，拦截 AJAX 请求中的 userId。"""
    import asyncio

    captured_user_id = None

    def _capture(request):
        nonlocal captured_user_id
        url = request.url
        if "userId=" in url:
            import re

            m = re.search(r"userId=(\d+)", url)
            if m:
                captured_user_id = int(m.group(1))

    detail_page.on("request", _capture)

    try:
        replay_menu = await detail_page.query_selector(
            'a:has-text("视频回放"), li:has-text("视频回放"), span:has-text("视频回放")'
        )
        if replay_menu is None:
            return None

        await replay_menu.click()
        await detail_page.wait_for_load_state("domcontentloaded", timeout=10000)
    except Exception as e:
        logger.warning("[platform] 点击'视频回放'失败: {}", e)
        return None

    for _ in range(20):
        if captured_user_id is not None:
            break
        await asyncio.sleep(0.5)

    return captured_user_id


async def fetch_replays(cookies: list[dict], c_id: int) -> list[dict]:
    """获取某门课程的录像课次列表（API 1）。

    c_id 为平台 cId（courseItem onclick 第一个参数），
    由 sync_courses_from_ve 存入 Course.platform_c_id。
    返回 [{id, uuid, videoId, classBeginTime, classEndTime,
    teacherName, teachTime)Str, courseBetween, ...}]。
    """
    return await list_replay_courses(_cookies_to_dict(cookies), c_id)


@_handle_platform_errors
async def list_user_courses(cookies: dict) -> list[dict]:
    """登录后自动获取用户可访问的所有课程列表（含 cId）。

    解析课程平台首页 HTML，从每个 courseItem 的 onclick=goPage(cId,...) 中提取。
    返回 [{cId, courseId, courseName, xkhId, xqCode}, ...]。
    cId 即 API 1 的 courseId 参数，无需手动配置 PLATFORM_DEFAULT_COURSE_ID。
    """
    async with _client(cookies) as c:
        resp = await c.get(
            "/back/coursePlatform/coursePlatform.shtml", params={"method": "toCoursePlatform"}
        )
        resp.raise_for_status()
        html = resp.text
    import re
    from pathlib import Path

    pattern = re.compile(r"goPage\('(\d+)','([^']+)','([^']+)','([^']+)'")
    name_pattern = re.compile(r"goPage\('(\d+)','[^']+','[^']+','[^']+'\)[^>]*>\s*([^<]+?)\s*<")
    names = {int(m.group(1)): m.group(2).strip() for m in name_pattern.finditer(html)}
    courses = []
    for m in pattern.finditer(html):
        cId = int(m.group(1))
        courses.append(
            {
                "cId": cId,
                "courseId": m.group(2),
                "courseName": names.get(cId, m.group(2)),
                "xkhId": m.group(3),
                "xqCode": m.group(4),
            }
        )
    if not courses:
        log_dir = Path(settings.log_dir)
        log_dir.mkdir(parents=True, exist_ok=True)
        (log_dir / "course_platform.html").write_text(html, encoding="utf-8")
        logger.warning(
            "[platform] 课程列表正则未匹配，HTML 已保存到 storage/logs/course_platform.html"
            "（长度 {}，含 goPage: {}）",
            len(html),
            "goPage" in html,
        )
    return courses


@_handle_platform_errors
async def list_replay_courses(cookies: dict, course_id: int) -> list[dict]:
    """API 1：获取课程录像课次列表。

    course_id 为 cId，由 list_user_courses() 自动获取，无需手动配置。
    返回 [{id, uuid, videoId, classBeginTime, teacherName, teachTimeStr, ...}]。
    id=courseSchedId 用于 get_stream_map；uuid=timeTableId 用于知识点 API。
    """
    async with _client(cookies) as c:
        resp = await c.get(
            _TEACH_CALENDAR, params={"method": "toDisplyTeachCourses", "courseId": course_id}
        )
        resp.raise_for_status()
        return resp.json().get("courseSchedList", [])


@_handle_platform_errors
async def get_stream_map(cookies: dict, course_sched_id: int, user_id: int) -> dict:
    """API 2：获取三路视频流地址（教师/学生/课件 HLS + RTMP）。

    user_id 由 cas_login() 自动提取，无需手动配置。
    返回 streamMap，含 teaStreamHlsUrl / stuStreamHlsUrl / vgaStreamHlsUrl。
    本项目 MVP 优先使用 teaStreamHlsUrl（教师音轨最清晰）。
    """

    async with _client(cookies) as c:
        resp = await c.get(
            _TEACH_CALENDAR,
            params={
                "method": "toDisplyCourseSchedDetail",
                "courseSchedId": course_sched_id,
                "userLevel": 1,
                "userId": user_id,
            },
        )
        resp.raise_for_status()
        data = resp.json()
        if "res" not in data:
            logger.error("[platform] get_stream_map 响应异常: {}", data)
            from app.core.exceptions import ExternalAPIError

            raise ExternalAPIError(
                code="PLATFORM_STREAM_ERROR",
                message=f"平台返回异常: {data.get('message', '未知错误')}",
            )
        return data["res"]["streamMap"]


_meta_cache: dict[str, tuple[float, dict]] = {}
_META_TTL = 300  # 5 分钟


async def fetch_course_meta(platform_course_id: str | None) -> dict:
    """供 pipeline/steps/metadata.py 调用：返回课程元数据与三路流。

    链式编排：sso_login → list_user_courses → list_replay_courses → get_stream_map。
    pipeline 同步上下文中需用 asyncio.run() 包装本协程。
    """
    if not platform_course_id or not settings.platform_base_url:
        return {}

    now = time.time()
    cached = _meta_cache.get(platform_course_id)
    if cached and now - cached[0] < _META_TTL:
        return cached[1]

    cookies = await sso_login(settings.platform_username, settings.platform_password)
    user_id = int(settings.platform_username)
    cookie_dict = _cookies_to_dict(cookies)
    courses = await list_user_courses(cookie_dict)
    target = next((c for c in courses if str(c["cId"]) == str(platform_course_id)), None)
    if target is None:
        raise ValueError(f"课程 cId={platform_course_id} 不在用户课程列表中")

    replays = await list_replay_courses(cookie_dict, target["cId"])
    tasks = [get_stream_map(cookie_dict, r["id"], user_id) for r in replays]
    stream_maps = await asyncio.gather(*tasks, return_exceptions=True)
    result = [
        {"replay": r, "stream_map": sm}
        for r, sm in zip(replays, stream_maps, strict=False)
        if not isinstance(sm, Exception)
    ]

    meta = {
        "cookies": cookie_dict,
        "user_id": user_id,
        "course": target,
        "replays": result,
    }
    _meta_cache[platform_course_id] = (now, meta)
    return meta


@_handle_platform_errors
async def list_keypoints(cookies: dict, rp_id: str) -> list[dict]:
    """API 3：获取平台已有知识点（章节标记）。

    可作为 LLM 抽取重点的补充/校验来源，zsd_wait_time 与 LLM 重点做时间点对齐校验（偏差 ≤ 2 秒）。
    返回 [{zsd_name, zsd_wait_time, sfm}]。
    """
    async with _client(cookies) as c:
        resp = await c.get(_QXKT, params={"method": "queryVeRpInfoZsd", "rpId": rp_id})
        resp.raise_for_status()
        return resp.json().get("zsdJson", [])


@_handle_platform_errors
async def get_subtitle_vtt(cookies: dict, rp_id: str) -> str:
    """API 6：获取平台已有 VTT 字幕。

    平台已有字幕时可直接用，作为硅基流动 ASR 结果的补充/校验；无则走 ASR 生成。
    返回 WebVTT 文本。
    """
    async with _client(cookies) as c:
        resp = await c.get(
            _QXKT, params={"method": "getSubtitleFile", "rpId": rp_id, "type": "vtt"}
        )
        resp.raise_for_status()
        return resp.text
