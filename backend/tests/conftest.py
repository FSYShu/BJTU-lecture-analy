# ruff: noqa: E402

"""pytest 公共夹具。

FastAPI 相关依赖在 ``client`` 夹具内部延迟导入：流水线单测
（``tests/test_pipeline``）因此只需要 pydantic / sqlalchemy / httpx 等轻量依赖。
"""
import sys

# pytest 插件可能在 conftest 加载前已导入 httpx，需先清除再 alias
for _mod in list(sys.modules):
    if (
        _mod == "httpx"
        or _mod.startswith("httpx.")
        or _mod == "httpcore"
        or _mod.startswith("httpcore.")
    ):
        del sys.modules[_mod]

import httpx2

# 让 `import httpx` 重定向到 httpx2，使 TestClient 等依赖 httpx 的库正常工作
httpx2.alias_httpx()

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.db.base import Base
from app.db.models import *  # noqa: F401,F403


@pytest.fixture()
def engine():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    yield engine
    engine.dispose()


@pytest.fixture()
def db(engine) -> Session:
    TestingSessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    session = TestingSessionLocal()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture()
def client(engine):
    from fastapi.testclient import TestClient

    from app.db.session import get_db
    from app.main import app

    TestingSessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)

    def override_get_db():
        session = TestingSessionLocal()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


@pytest.fixture()
def db_session():
    """内存 SQLite 会话，供流水线各步骤的单测直接读写 ORM。"""
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    TestingSessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()