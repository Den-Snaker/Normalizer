from datetime import datetime
import io
import json
from unittest.mock import AsyncMock

import httpx
import pytest
from docx import Document
from openpyxl import Workbook, load_workbook
from pypdf import PdfWriter
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import main
from database import get_session
from models import Base, Order
from services import gemini


@pytest.fixture(autouse=True)
def no_live_dependencies(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("DATABASE_URL", raising=False)
    def forbid(*args, **kwargs):
        pytest.fail("Tests must not open production sessions or create live provider clients")
    monkeypatch.setattr("database.create_async_engine", forbid)
    monkeypatch.setattr(gemini.genai, "Client", forbid)


@pytest.fixture
async def session_factory(tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'test.sqlite'}")
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        yield async_sessionmaker(engine, expire_on_commit=False)
    finally:
        await engine.dispose()


@pytest.fixture
async def client(session_factory):
    async def test_session():
        async with session_factory() as session:
            yield session

    main.app.dependency_overrides[get_session] = test_session
    try:
        # ASGITransport doesn't invoke lifespan; never start the PostgreSQL app.
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=main.app), base_url="http://test",
        ) as client:
            yield client
    finally:
        main.app.dependency_overrides.pop(get_session)


def payload(processing_id="order-test"):
    return {
        "processing_id": processing_id,
        "customer_name": "Компания",
        "items": [
            {"name": "Ноутбук", "category": "Ноутбуки", "quantity": 2,
             "characteristics": [{"name": "ОЗУ", "value": "16 ГБ"}]},
            {"name": "Мышь", "category": "Мышь"},
        ],
    }


async def test_order_insert_round_trip_and_conflict(client):
    created = await client.post("/orders", json=payload())
    assert created.status_code == 200
    order = created.json()
    assert order["total_quantity"] == 3
    assert {item["name"] for item in order["items"]} == {"Ноутбук", "Мышь"}
    duplicate = await client.post("/orders", json=payload())
    assert duplicate.status_code == 409
    found = await client.get(f"/orders/{order['id']}")
    assert found.status_code == 200
    assert len(found.json()["items"]) == 2


@pytest.mark.parametrize(("path", "method"), [
    ("/orders/invalid", "GET"),
    ("/orders/invalid/export", "GET"),
    ("/dictionary/invalid", "DELETE"),
    ("/orders?start_date=not-a-date", "GET"),
    ("/orders?limit=-1", "GET"),
    ("/orders/export/report?end_date=2026-03-32", "GET"),
    ("/orders?start_date=2026-03-31&end_date=2026-03-30", "GET"),
])
async def test_invalid_queries_return_422(client, path, method):
    assert (await client.request(method, path)).status_code == 422


@pytest.mark.parametrize("quantity", [0, -1, 2_147_483_648])
async def test_invalid_quantity(client, quantity):
    order = payload()
    order["items"][0]["quantity"] = quantity
    assert (await client.post("/orders", json=order)).status_code == 422


async def test_quantity_sum_must_fit_db(client):
    order = payload()
    order["items"][0]["quantity"] = 2_147_483_647
    assert (await client.post("/orders", json=order)).status_code == 422


async def test_date_range_excludes_next_midnight(client, session_factory):
    async with session_factory() as session:
        session.add_all([
            Order(processing_id="before", processing_date=datetime(2026, 3, 29, 23, 59, 59)),
            Order(processing_id="start", processing_date=datetime(2026, 3, 30, 0, 0)),
            Order(processing_id="end", processing_date=datetime(2026, 3, 30, 23, 59, 59, 999999)),
            Order(processing_id="after", processing_date=datetime(2026, 3, 31, 0, 0)),
        ])
        await session.commit()
    params = {"start_date": "2026-03-30", "end_date": "2026-03-30"}
    response = await client.get("/orders", params=params)
    assert response.status_code == 200
    assert [row["processing_id"] for row in response.json()] == ["end", "start"]


@pytest.mark.parametrize(("endpoint", "filename", "content", "status"), [
    ("/process-file", "document.xls", b"data", 415),
    ("/process-file", "document.doc", b"data", 415),
    ("/process-file", "document.txt", b"", 422),
    ("/process-file", "document.txt", b" \n", 422),
    ("/process-file", "document.docx", b"not a document", 422),
    ("/dictionary/import", "dictionary.xlsx", b"not a workbook", 422),
    ("/dictionary/import", "dictionary.xls", b"data", 415),
])
async def test_invalid_files(client, endpoint, filename, content, status):
    response = await client.post(endpoint, files={"file": (filename, content)})
    assert response.status_code == status


async def test_file_size_checked_before_parse(client, monkeypatch):
    monkeypatch.setattr(main, "MAX_UPLOAD_BYTES", 8)
    parser = AsyncMock()
    monkeypatch.setattr(main, "parse_file", parser)
    response = await client.post("/process-file", files={"file": ("sample.txt", b"a" * 9)})
    assert response.status_code == 413
    parser.assert_not_awaited()


async def test_process_docx_extracts_table_and_persists_result(client, monkeypatch):
    document = Document()
    document.add_paragraph("Запрос оборудования")
    row = document.add_table(rows=1, cols=2).rows[0]
    row.cells[0].text = "Ноутбук"
    row.cells[1].text = "2"
    output = io.BytesIO()
    document.save(output)
    extract = AsyncMock(return_value={
        "items": [{"category": "Ноутбуки", "name": "Ноутбук", "quantity": 2}],
        "metadata": {"customer_name": "Заказчик"},
        "token_usage": "K_2+P_3=T_5",
    })
    enrich = AsyncMock(return_value={"ktru_code": "26.20.11.110-00000001"})
    monkeypatch.setattr(main, "extract_data_with_schema", extract)
    monkeypatch.setattr(main, "enrich_item_with_ktru", enrich)
    response = await client.post("/process-file", files={"file": ("sample.DOCX", output.getvalue())})
    assert response.status_code == 200
    assert "Ноутбук | 2" in extract.await_args.args[0]
    order = (await client.get(f"/orders/{response.json()['order_id']}")).json()
    assert order["customer_name"] == "Заказчик"
    assert order["total_quantity"] == 2
    assert order["items"][0]["ktru_code"] == "26.20.11.110-00000001"


async def test_textless_pdf_does_not_invoke_provider(client, monkeypatch):
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    output = io.BytesIO()
    writer.write(output)
    provider = AsyncMock()
    monkeypatch.setattr(main, "extract_data_with_schema", provider)
    response = await client.post("/process-file", files={"file": ("textless.pdf", output.getvalue())})
    assert response.status_code == 422
    assert response.json()["detail"] == "В документе нет извлекаемого текста"
    provider.assert_not_awaited()


async def test_cors_applies_to_browser_origins(client):
    for origin, expected in [("http://127.0.0.1:3000", 200), ("https://unrelated.example", 400)]:
        response = await client.options("/orders", headers={
            "Origin": origin, "Access-Control-Request-Method": "POST",
        })
        assert response.status_code == expected
        if expected == 200:
            assert response.headers["Access-Control-Allow-Origin"] == origin
        else:
            assert "Access-Control-Allow-Origin" not in response.headers


async def test_missing_server_key_is_503(client):
    response = await client.post("/ai/extract", json={"content": "Заказ"})
    assert response.status_code == 503


async def test_invalid_model_output_is_not_saved_as_a_blank_order(client, monkeypatch):
    monkeypatch.setattr(gemini, "generate", AsyncMock(return_value=gemini.types.GenerateContentResponse()))
    response = await client.post("/process-file", files={"file": ("sample.txt", b"Order")})
    assert response.status_code == 502
    assert (await client.get("/orders")).json() == []


async def test_dictionary_import_deduplicates_names(client):
    workbook = Workbook()
    workbook.active.append(["Категория", "Поле"])
    workbook.active.append(["Ноутбуки", "ОЗУ"])
    workbook.active.append(["Ноутбуки", "ОЗУ"])
    output = io.BytesIO()
    workbook.save(output)
    response = await client.post("/dictionary/import", files={"file": ("dict.xlsx", output.getvalue())})
    assert response.status_code == 200
    assert response.json()["imported"] == 1
    assert (await client.get("/dictionary")).json()[0]["field_name"] == "ОЗУ"


async def test_report_treats_document_values_as_text(client):
    order = payload()
    order["items"][0]["name"] = "=1+1"
    assert (await client.post("/orders", json=order)).status_code == 200
    response = await client.get("/orders/export/report")
    assert response.status_code == 200
    rows = list(load_workbook(io.BytesIO(response.content)).active.iter_rows())
    cell = next(cell for row in rows for cell in row if cell.value == "=1+1")
    assert cell.data_type == "s"


@pytest.fixture
def mock_ollama(monkeypatch):
    def install(handler):
        factory = httpx.AsyncClient
        monkeypatch.setattr(main.httpx, "AsyncClient", lambda **kwargs: factory(
            transport=httpx.MockTransport(handler), **kwargs,
        ))
    return install


async def test_ollama_proxies_json_without_leaking_key_into_body(client, mock_ollama):
    def handler(request):
        assert request.url == httpx.URL("https://ollama.com/api/generate")
        assert request.headers["Authorization"] == "Bearer mock-key"
        body = json.loads(request.content)
        assert body == {"model": "fake-model", "prompt": "test", "stream": False,
                        "format": "json", "images": ["dGVzdA=="]}
        return httpx.Response(200, json={"response": "ok", "prompt_eval_count": 4, "eval_count": 3})
    mock_ollama(handler)
    result = await client.post("/ollama/generate", json={
        "model": "fake-model", "prompt": "test", "stream": True,
        "format": "json", "images": ["dGVzdA=="], "api_key": "mock-key",
    })
    assert result.status_code == 200
    assert result.json() == {"response": "ok", "token_usage": "K_4+P_3=T_7"}


async def test_ollama_rejects_missing_key_before_network(client, mock_ollama):
    mock_ollama(lambda _: pytest.fail("no key means no request"))
    response = await client.post("/ollama/generate", json={"model": "fake-model", "prompt": "test"})
    assert response.status_code == 400


@pytest.mark.parametrize(("upstream_status", "status"), [(200, 502), (401, 401), (429, 429), (500, 502)])
async def test_ollama_does_not_expose_upstream_body(client, mock_ollama, upstream_status, status):
    mock_ollama(lambda _: httpx.Response(upstream_status, text="Mock private upstream detail"))
    response = await client.post("/ollama/generate", json={
        "model": "fake-model", "prompt": "test", "api_key": "mock-key",
    })
    assert response.status_code == status
    assert "Mock private upstream detail" not in response.text


async def test_ollama_timeout_is_504(client, mock_ollama):
    def timeout(request):
        raise httpx.ReadTimeout("mock timeout", request=request)
    mock_ollama(timeout)
    response = await client.post("/ollama/generate", json={
        "model": "fake-model", "prompt": "test", "api_key": "mock-key",
    })
    assert response.status_code == 504


async def test_provider_wait_does_not_hold_database_connection(client, session_factory, monkeypatch):
    from sqlalchemy import event
    engine = session_factory.kw["bind"].sync_engine
    active = {"connections": 0}
    def checkout(*_): active["connections"] += 1
    def checkin(*_): active["connections"] -= 1
    event.listen(engine, "checkout", checkout)
    event.listen(engine, "checkin", checkin)
    async def extract(*_):
        assert active["connections"] == 0
        return {"items": [{"name": "Ноутбук", "category": "Ноутбуки", "quantity": 1}],
                "metadata": {}, "token_usage": "fixture"}
    async def enrich(*_):
        assert active["connections"] == 0
        return {"ktru_code": "26.20.11.110-00000001"}
    monkeypatch.setattr(main, "extract_data_with_schema", extract)
    monkeypatch.setattr(main, "enrich_item_with_ktru", enrich)
    try:
        response = await client.post("/process-file", files={"file": ("order.txt", b"Order fixture")})
        assert response.status_code == 200
    finally:
        event.remove(engine, "checkout", checkout)
        event.remove(engine, "checkin", checkin)


@pytest.mark.parametrize("optional_enrichment", [{"ktru_code": None}, {"ktru_code": 17}, {}])
async def test_invalid_optional_enrichment_does_not_discard_valid_order(client, monkeypatch, optional_enrichment):
    monkeypatch.setattr(main, "extract_data_with_schema", AsyncMock(return_value={
        "items": [{"name": "Ноутбук", "category": "Ноутбуки", "quantity": 1}],
        "metadata": {}, "token_usage": "fixture"}))
    monkeypatch.setattr(main, "enrich_item_with_ktru", AsyncMock(return_value=optional_enrichment))
    response = await client.post("/process-file", files={"file": ("order.txt", b"Order fixture")})
    assert response.status_code == 200
    saved = await client.get("/orders/" + response.json()["order_id"])
    assert saved.status_code == 200 and saved.json()["items"][0]["ktru_code"] is None
