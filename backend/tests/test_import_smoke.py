"""导入冒烟测试：确保所有 app 子模块可被 Python 导入。

任何 NameError、ImportError、SyntaxError 都会在此测试中暴露，
避免类似 ``_is_login_page`` 未定义却在 mock 测试中被跳过的问题。

使用 ``importlib`` 动态遍历 ``app/`` 下所有 ``.py`` 文件并逐一导入。
"""
import importlib
import pkgutil

import pytest

import app

# 收集所有 app 子模块的全限定名
_all_modules: list[str] = []
for _module_info in pkgutil.walk_packages(app.__path__, prefix="app."):
    _all_modules.append(_module_info.name)


@pytest.mark.parametrize("module_name", _all_modules)
def test_module_imports_without_error(module_name: str) -> None:
    """每个 app 子模块都必须能被成功导入。"""
    importlib.import_module(module_name)