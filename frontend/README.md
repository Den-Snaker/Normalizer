# Веб-интерфейс Normalizer

React/TypeScript SPA для разбора документов, настройки модели, справочника КТРУ и истории заказов. Нужен Node.js 24 LTS (не ниже 24.12.0).

```bash
npm ci --ignore-scripts
npm run dev
```

Откройте <http://127.0.0.1:3000>. FastAPI и PostgreSQL запускаются отдельно по [инструкции в корне](../README.md). Не добавляйте ключи в переменные Vite: вводите их в интерфейсе для текущей вкладки.

Проверки: `npm run typecheck`, `npm test`, `npm run build`.
