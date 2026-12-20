from pydantic import BaseModel, ConfigDict, Field, model_validator
from typing import Optional, List, Dict, Any
from datetime import datetime
from uuid import UUID
from settings import DEFAULT_GEMINI_MODEL


class Characteristic(BaseModel):
    name: str
    value: str


class EquipmentItemCreate(BaseModel):
    category: str = Field(min_length=1, max_length=100)
    name: str = Field(min_length=1)
    ktru_code: Optional[str] = Field(default=None, max_length=100)
    quantity: int = Field(default=1, ge=1, le=2_147_483_647)
    characteristics: Optional[List[Characteristic]] = None


class EquipmentItemResponse(BaseModel):
    id: UUID
    category: str
    name: str
    ktru_code: Optional[str]
    quantity: int
    characteristics: Optional[List[Characteristic]]

    model_config = ConfigDict(from_attributes=True)


class OrderCreate(BaseModel):
    processing_id: str = Field(min_length=1, max_length=100)
    source_file: Optional[str] = Field(default=None, max_length=500)
    doc_date: Optional[str] = Field(default=None, max_length=50)
    customer_name: Optional[str] = Field(default=None, max_length=500)
    customer_inn: Optional[str] = Field(default=None, max_length=20)
    customer_address: Optional[str] = None
    other_details: Optional[str] = None
    items: List[EquipmentItemCreate]
    token_usage: Optional[str] = Field(default=None, max_length=100)

    @model_validator(mode="after")
    def check_total_quantity(self):
        if sum(item.quantity for item in self.items) > 2_147_483_647:
            raise ValueError("total_quantity exceeds the database limit")
        return self


class OrderResponse(BaseModel):
    id: UUID
    processing_id: str
    source_file: Optional[str]
    doc_date: Optional[str]
    processing_date: datetime
    customer_name: Optional[str]
    customer_inn: Optional[str]
    customer_address: Optional[str]
    other_details: Optional[str]
    token_usage: Optional[str]
    total_quantity: int
    items: List[EquipmentItemResponse]

    model_config = ConfigDict(from_attributes=True)


class DictionaryFieldCreate(BaseModel):
    category: str = Field(min_length=1, max_length=100)
    field_name: str = Field(min_length=1, max_length=255)
    is_active: bool = True
    unit: Optional[str] = Field(default=None, max_length=120)
    possible_values: Optional[str] = None


class DictionaryFieldResponse(BaseModel):
    id: UUID
    category: str
    field_name: str
    is_active: bool
    unit: Optional[str]
    possible_values: Optional[str]

    model_config = ConfigDict(from_attributes=True)


class CategoryMetadataCreate(BaseModel):
    category: str
    ktru_index: Optional[str] = None


class CategoryMetadataResponse(BaseModel):
    id: UUID
    category: str
    ktru_index: Optional[str]

    model_config = ConfigDict(from_attributes=True)


class ExtractRequest(BaseModel):
    content: str
    model: str = DEFAULT_GEMINI_MODEL


class ExtractResponse(BaseModel):
    items: List[EquipmentItemCreate]
    metadata: Dict[str, Any]
    token_usage: str


class EnrichRequest(BaseModel):
    item: EquipmentItemCreate
    model: str = DEFAULT_GEMINI_MODEL


class EnrichResponse(BaseModel):
    ktru_code: str
    token_usage: str


class DuplicateCheckRequest(BaseModel):
    category: str
    fields: List[str]


class DuplicateGroup(BaseModel):
    suggested_name: str
    duplicates: List[str]


class DuplicateCheckResponse(BaseModel):
    groups: List[DuplicateGroup]
    token_usage: str


class KtruLookupResponse(BaseModel):
    text: str
    token_usage: str
    sources: List[Dict[str, str]]


class ConnectionStatus(BaseModel):
    ok: bool
    message: str


class ScannedCodeCreate(BaseModel):
    group_code: str
    item_id: str
    item_name: Optional[str] = None
    status: str = "found"
    characteristics: Optional[dict] = None


class OllamaRequest(BaseModel):
    model: str
    prompt: str
    stream: bool = False
    options: Optional[Dict[str, Any]] = None
    images: Optional[List[str]] = None
    format: Optional[str | Dict[str, Any]] = None
    api_key: Optional[str] = Field(default=None, repr=False)


class OllamaResponse(BaseModel):
    response: str
    token_usage: Optional[str] = None
