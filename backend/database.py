import os
from collections.abc import AsyncIterator
from functools import lru_cache

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine


@lru_cache(maxsize=1)
def get_engine():
    database_url = os.getenv("DATABASE_URL")
    if not database_url:
        raise RuntimeError("Set DATABASE_URL (postgresql+asyncpg://...) before starting the API")
    return create_async_engine(database_url, pool_size=10, max_overflow=20)


def async_session() -> AsyncSession:
    return async_sessionmaker(get_engine(), expire_on_commit=False)()


async def get_session() -> AsyncIterator[AsyncSession]:
    async with async_session() as session:
        yield session


async def init_db():
    from models import Base
    async with get_engine().begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.execute(text("ALTER TABLE orders ADD COLUMN IF NOT EXISTS other_details TEXT"))
        await conn.execute(text("ALTER TABLE dictionary_fields ADD COLUMN IF NOT EXISTS unit VARCHAR(120)"))
        await conn.execute(text("ALTER TABLE dictionary_fields ADD COLUMN IF NOT EXISTS possible_values TEXT"))
        await conn.execute(text("ALTER TABLE orders ADD COLUMN IF NOT EXISTS source_file VARCHAR(500)"))


async def check_connection() -> bool:
    try:
        async with get_engine().connect() as conn:
            await conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False
