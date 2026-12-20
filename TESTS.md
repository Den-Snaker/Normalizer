# Тесты Normalizer

Из корня репозитория, после создания виртуального окружения Python 3.12 и установки Node.js (см. [README](README.md)):

```bash
.venv/bin/python -m pip install -r backend/requirements-test.txt
.venv/bin/python -m pytest -q -c backend/pytest.ini backend

npm --prefix frontend ci --ignore-scripts
npm --prefix frontend run typecheck
npm --prefix frontend test
npm --prefix frontend run build
```

В Windows вместо `.venv/bin/python` используйте `.\.venv\Scripts\python.exe`.
Для локальной разработки доступны `npm --prefix frontend run test:watch` и `npm --prefix frontend run test:coverage`. Последняя команда пишет отчёт в `frontend/coverage/`.

- **Pytest:** модели Pydantic, API через ASGI-клиент, временная SQLite с SQLAlchemy, образцы DOCX/XLSX и подменённый HTTP-клиент Ollama. Это не интеграционная проверка PostgreSQL или миграций.
- **Vitest:** проверка модулей маршрутизации Ollama, настроек и удалённого API, парсинга документов и PDF-веток с подменённым PDF.js. Firestore Lite: реальная локальная инициализация SDK с тестовой конфигурацией, операции чтения/записи подменены; ни эмулятор, ни рабочий проект не используются. Ранние наборы тестов вспомогательных вычислений включают локальные копии некоторых функций и не доказывают покрытие исходного кода.
- **CI** использует те же команды и не разворачивает приложение. Не используйте в тестах содержимое реальных заказов, рабочую БД, ключи или платные API: создавайте синтетические документы, временное хранилище и подменяйте сеть.

Результаты конкретного прохода и его ограничения: [MAINTENANCE_REPORT.md](MAINTENANCE_REPORT.md).
