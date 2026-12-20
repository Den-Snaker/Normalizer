# Отчёт о сопровождении Normalizer — 2026-12-20

База сравнения: `81e67edf797d7227fc223904c5a889793e64555b`. Это первый ограниченный проход по основному FastAPI/React и зависимостям исторического Express; без публикации или развёртывания.

## Исходные проблемы и исправления

| Проблема | Изменение и проверка |
|---|---|
| Некорректные даты, UUID и количества могли приводить к ошибкам БД; верхняя граница включала ровно полночь следующего дня. Повторный `processing_id` падал на уникальном индексе. | Проверка параметров и размеров, граница `<` следующей полуночи UTC, атомарная запись заказа с позициями, возврат `409` при конфликте. Проверено ASGI-запросами с временной SQLite: создание, чтение, повтор, ошибки запроса и обе границы периода. |
| Неподдерживаемые файлы возвращали `500`, бинарный DOC был заявлен как читаемый без подходящего парсера, не было границы чтения. Пустое распознавание могло сохраниться в истории. | Серверные загрузки возвращают `415`, `413` или `422` для соответствующих случаев; лимит файла 16 МиБ, офлоад разбора, строгий TXT UTF-8, переиспользование контрактов заказа, сохранение только при наличии позиций. XLSX-импорт закрывает книгу, пропускает пустые значения и дедуплицирует поля; серверные XLSX-отчёты записывают исходные строки как текст. Регрессии: синтетические DOCX с таблицей, PDF без текста, XLSX, сбой модели и лимит файла. |
| Локальный Ollama получал путь FastAPI вместо `/api/generate`; облачная генерация игнорировала настройки API, сервер терял `format`, возвращал сырые сообщения провайдера и не различал транспортные ошибки. | Один клиентский маршрут для тестового и обычного запроса, разные конечные точки для local/cloud, JSON-режим и вложения доходят до Ollama Cloud, ошибки сети/тайм-аута или ответа возвращаются без тела upstream. Проверено заглушками HTTP в Python и JS. |
| Серверный Gemini по умолчанию использовал остановленный `gemini-2.0-flash`; неожиданный ответ превращался в пустой заказ. | `gemini-3.6-flash` с серверным переопределением `GEMINI_MODEL`, async SDK с закрытием клиентов и тайм-аутом, обработка отсутствия ключа, недоступности и неверного формата. Реальные запросы к Gemini не выполнялись. |
| Ключи могли попадать в bundle и в сохранённую Base64-конфигурацию, а публичный прокси мог стать посредником при доступе к API. Vite принимал произвольные записи в локальный журнал. | Убраны определения ключей Vite, внешнего прокси и запись журнала через dev HTTP. Ключи и токены интерфейса остаются в памяти вкладки; импорт/чтение старых настроек отбрасывают секреты. FastAPI импортируется без `.env` и создания движка БД; явное окружение, локальный CORS. Проверено тестами настроек, CORS и сборкой с синтетическими маркерами. Это не аутентификация. |
| PDF.js грузил закреплённый на старой версии CDN-воркер, короткие текстовые PDF могли превращаться в изображения; Tailwind подтягивал внешние скрипты при открытии приложения. | Версия воркера соответствует библиотеке в lockfile, CSS собирается локально, PDF открывается один раз и освобождается, распознанный текст не теряется по длине. При отсутствии текста ограничены количество и размеры растровых страниц. Проверены короткий PDF и fallback с подменённым PDF.js, прямой PDF для Gemini, XLSX round trip. |
| Неудачный DELETE на сервере считался успешным на клиенте; локальные заказы могли пропасть из выдачи при наличии любой удалённой истории. TypeScript-проверка исходной версии падала. | HTTP-ошибка останавливает локальную очистку. Сохранение и выгрузка могут завершиться при сбое синхронизации, с видимым предупреждением; история объединяется по `processingId`. Добавлены `typecheck` и регрессия DELETE, согласованы типы настроек, сканера, справочника и вложений. |
| Документация запускала frontend из несуществующего каталога и смешивала варианты backend. Старая конфигурация Compose публиковала порты БД и API. | Новая инструкция на русском, отдельные шаблоны окружения, Compose с loopback и same-origin `/api`, сборочные контексты без локальных `.env`. Исторический Express требует явный DSN, слушает loopback и обрабатывает отказ получения соединения. Добавлен CI с `contents: read`, без секретов, публикации или деплоя. |

## Зависимости и результаты

Среда: Python 3.12.3, Node 24.22.2, npm 11.19.1, Docker Compose 5.7.0. Python устанавливался только в проектное окружение. В обеих npm-частях использовался `npm ci --ignore-scripts`.

| Проверка | База | Итог |
|---|---|---|
| `.venv/bin/python -m pytest -q -c backend/pytest.ini backend` | 29 passed | **64 passed** |
| `.venv/bin/python -m pip check` | OK | OK |
| `pip-audit --path .venv/lib/python3.12/site-packages --progress-spinner off` (pip-audit 2.10.1 в отдельном venv) | 143 записи сканера в 5 пакетах, в т.ч. pip 24.0 и повторные записи отдельных advisory; также pypdf, Starlette, python-multipart и python-dotenv | **No known vulnerabilities found**, включая обновлённый локальный pip 26.3.1 |
| `npm --prefix frontend run typecheck` | Не проходил | OK |
| `npm --prefix frontend test` | 47 passed; часть тестов проверяет скопированную логику | **62 passed**, 6 файлов |
| `npm --prefix frontend run test:coverage` | Не был настроен рабочий провайдер покрытия | OK, 62 passed; для `services/**/*.ts` 15,56% statements, 9,31% branches, 16,18% lines. Не метрика всего приложения. |
| `npm --prefix frontend run build` | OK с предупреждениями | OK, Vite 6.4.6, отдельные локальные CSS и PDF-worker. Остаётся предупреждение о размере JS-чанков. В выходных файлах не найдено подставленных тестовых ключей, старых CDN/прокси и строки импорта `@grpc/grpc-js`. |
| `npm --prefix frontend audit`; `npm --prefix frontend audit --omit=dev` | Полный: 30 (7 critical, 14 high, 8 moderate, 1 low) | **0 известных уязвимостей**, exit 0 в обоих режимах. До отдельного обновления Firebase оставалось 4 high. |
| `npm --prefix backend audit`; `node --check backend/server.js` | Express без lockfile | **0 npm vulnerabilities**, синтаксис OK; запуск без `LEGACY_DATABASE_URL` немедленно завершается без обращения к БД. |
| `docker compose --env-file /dev/null config --quiet` с синтетическим паролем; OpenAPI с ASGI `root_path=/api` in-process | — | Конфигурация Compose прошла; без пароля конфигурация отклоняется. Проверка встроенного OpenAPI не запускает lifespan/PostgreSQL. |
| `git diff --check`; YAML CI | — | OK |

- **Python**: FastAPI 0.168.3 и Starlette 1.11.2, pypdf 6.21.4 (минимально выбранная исправленная ветка), python-multipart 0.0.37, python-dotenv 1.2.4, SQLAlchemy 2.0.59, asyncpg 0.32.0, Google Gen AI 1.75.0; убраны неиспользуемые прямые зависимости. `requirements-test.txt` включает рабочие зависимости, не дублирует их; прямые пины — не хешированный транзитивный lockfile.
- **Frontend**: Vite остаётся на поддерживаемой ветке 6.4; Vitest повышен точечно до исправленной ветки 4.1 (registry peer range включает Vite 6; прогнаны typecheck, все тесты, покрытие и сборка). Обновлены Mammoth 1.13.1 и PDF.js 4.10.38. SheetJS CE 0.20.3 взят из официального tarball издателя, URL и integrity сохранены в lockfile. Не применялся `npm audit fix --force`.
- **Firebase**: 12.19.0 → 13.5.1; `@firebase/app` 0.16.8, `@firebase/firestore` 4.21.0 и `@grpc/grpc-js` 1.14.7 в заявленном диапазоне `~1.14.7`, без override. Порог Node.js 24.12.0 установлен в npm/CI. По заметкам v13 несовместимые изменения касаются AI Logic, который Normalizer не импортирует; изменения Firestore в BSON, типах `UpdateData` и Pipelines не затрагивают используемые операции. Настройка эмулятора через cookie на не-loopback origin (ограниченная в 13.5) в проекте не используется.
- **Проверка совместимости Firebase**: typecheck и сборка подтвердили доступность существующих модульных импортов `firebase/app` и `firebase/firestore/lite`. Регрессии используют реальный SDK локально с синтетическими настройками, но подменяют запросы. Проверены чтение и запись формы заказа, нормализация полей справочника, смена активного проекта без удаления чужих приложений и проверка несохранённых настроек без подмены сохранённого проекта.

## Ограничения

Не запускались PostgreSQL/Compose-контейнеры, настоящий браузер, CI на GitHub, эмулятор или рабочий Firestore, Ollama, Gemini, OpenRouter или внешние страницы КТРУ. Не читались рабочие `.env`, базы и документы. SQLite покрывает порядки записей/ошибок, но не PostgreSQL-миграции и блокировки. Парсинг некоторых форматов и внешних карточек остаётся эвристическим; реальные пароли, OCR, квоты и разные правила поставщиков модельными тестами не проверяются. API рассчитан на доверенный локальный запуск — перед сетевым использованием нужны аутентификация, авторизация, TLS и отдельные лимиты запросов/распаковки. Исторические установщики для Windows/Linux не проверялись.

## Первичные источники

- [Снятие моделей Gemini с поддержки](https://aistudio.google.com/docs/deprecations), [Gemini 3.6 Flash и поддерживаемые входы](https://aistudio.google.com/docs/models/gemini-3.6-flash), [контекстные менеджеры Google Gen AI Python SDK](https://googleapis.github.io/python-genai/).
- [Ollama generate](https://docs.ollama.com/api/generate), [Ollama Cloud и ключи](https://docs.ollama.com/quickstart), [OpenRouter Authentication](https://openrouter.ai/docs/api_reference/authentication).
- [FastAPI в PyPI](https://pypi.org/project/fastapi/0.168.3/), [Starlette в PyPI](https://pypi.org/project/starlette/1.11.2/), [pypdf 6.21.4](https://pypi.org/project/pypdf/6.21.4/), [журнал pypdf](https://pypdf.readthedocs.io/en/latest/meta/CHANGELOG.html), [python-multipart в PyPI](https://pypi.org/project/python-multipart/0.0.37/).
- [Поддерживаемые Vite-ветки](https://vite.dev/releases), [Vite и публичные env-переменные](https://vite.dev/guide/env-and-mode.html), [миграция Vitest 4](https://v4.vitest.dev/guide/migration.html), [метаданные Vitest 4.1.12](https://registry.npmjs.org/vitest/4.1.12).
- [SheetJS CE, установка из tarball](https://docs.sheetjs.com/docs/getting-started/installation/nodejs/), [GHSA-4r6h-8v6p-xvw6](https://github.com/advisories/GHSA-4r6h-8v6p-xvw6), [GHSA-5pgg-2g8v-p4x9](https://github.com/advisories/GHSA-5pgg-2g8v-p4x9).
- [Журнал Firebase JS SDK](https://firebase.google.com/support/release-notes/js), [релиз 13.5.1](https://github.com/firebase/firebase-js-sdk/releases/tag/firebase%4013.5.1), [справочник Firestore Lite](https://firebase.google.com/docs/reference/js/firestore_lite), [метаданные Firestore 4.21.0](https://registry.npmjs.org/@firebase%2ffirestore/4.21.0), [gRPC advisory 1](https://github.com/advisories/GHSA-m9gg-hp2v-232j), [gRPC advisory 2](https://github.com/advisories/GHSA-f596-whhp-79r4).

## Повторный локальный прогон координатора

На итоговом коде повторно прошли 64 Python-теста, 62 frontend-теста, TypeScript, Vite build, полный и production npm audit (0). Независимое ревью ограничено критичными изменёнными границами; не весь репозиторий проверяется сторонними рецензентами. Реальные интеграционные ограничения перечислены выше.
