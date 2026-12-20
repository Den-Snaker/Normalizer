import asyncio
from io import BytesIO
from pathlib import Path

from docx import Document
from pypdf import PdfReader
import extract_msg


def parse_pdf(content: bytes) -> str:
    reader = PdfReader(BytesIO(content))
    return "\n".join(text for page in reader.pages if (text := page.extract_text()))


def parse_docx(content: bytes) -> str:
    doc = Document(BytesIO(content))
    paragraphs = [p.text for p in doc.paragraphs if p.text.strip()]
    for table in doc.tables:
        for row in table.rows:
            row_text = " | ".join(cell.text.strip() for cell in row.cells if cell.text.strip())
            if row_text:
                paragraphs.append(row_text)
    return "\n".join(paragraphs)


def parse_msg(content: bytes) -> str:
    with extract_msg.Message(content) as msg:
        parts = []
        if msg.subject:
            parts.append(f"Тема: {msg.subject}")
        if msg.sender:
            parts.append(f"От: {msg.sender}")
        if msg.date:
            parts.append(f"Дата: {msg.date}")
        if msg.body:
            parts.append(f"\n{msg.body}")
        return "\n".join(parts)


_PARSERS = {
    ".pdf": parse_pdf,
    ".docx": parse_docx,
    ".msg": parse_msg,
    ".txt": lambda content: content.decode("utf-8-sig"),
}


async def parse_file(file_content: bytes, filename: str) -> str:
    ext = Path(filename).suffix.lower()
    if ext not in _PARSERS:
        raise ValueError(f"Unsupported file type: {ext}")
    return await asyncio.to_thread(_PARSERS[ext], file_content)


def get_allowed_extensions() -> list[str]:
    return list(_PARSERS)
