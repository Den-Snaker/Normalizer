import Dexie, { type Table } from 'dexie';
import { EquipmentCategory, DictionaryField, OrderMetadata, EquipmentItem, LLMConfig } from '../types';
import { CATEGORIES_CONFIG, CATEGORY_KTRU_INDICES } from '../constants.tsx';
import { initializeApp, deleteApp, type FirebaseApp, type FirebaseOptions } from 'firebase/app';
import { 
  getFirestore, 
  collection, 
  getDocs, 
  addDoc, 
  query, 
  where, 
  doc, 
  setDoc,
  Firestore,
  QueryDocumentSnapshot
} from 'firebase/firestore/lite';

const DB_CONFIG_KEY = 'ktru_db_config_enc';

type LLMKeys = Pick<LLMConfig, 'googleApiKey' | 'openrouterApiKey' | 'ollamaCloudApiKey'>;
const NO_LLM_KEYS: LLMKeys = { googleApiKey: '', openrouterApiKey: '', ollamaCloudApiKey: '' };
let sessionKeys = { ...NO_LLM_KEYS, ktru44Token: '', ktru44ShortToken: '' };

// Тип хранилища: Классический API (Postgres) или Serverless (Firebase)
export type StorageType = 'postgres_api' | 'firebase';

export interface DBConfig {
  type: StorageType;
  // Postgres fields
  host: string;
  port: string;
  
  // Firebase fields
  firebaseApiKey: string;
  firebaseAuthDomain: string;
  firebaseProjectId: string;
  firebaseStorageBucket: string;
  firebaseMessagingSenderId: string;
  firebaseAppId: string;

  // Common
  model: string;
  ktruSource: 'zakupki.gov.ru' | 'zakupki44fz.ru';
  ktru44Token: string;
  ktru44ShortToken: string;

  // LLM Config
  llm: LLMConfig;
}

const DEFAULT_CONFIG: DBConfig = {
  type: 'postgres_api',
  host: 'localhost',
  port: '8000',
  firebaseApiKey: "",
  firebaseAuthDomain: "",
  firebaseProjectId: "",
  firebaseStorageBucket: "",
  firebaseMessagingSenderId: "",
  firebaseAppId: "",
  model: 'gemini-3.6-flash',
  ktruSource: 'zakupki.gov.ru',
  ktru44Token: '',
  ktru44ShortToken: '',
  llm: {
    provider: 'google',
    googleApiKey: '',
    googleModel: 'gemini-3.6-flash',
    openrouterApiKey: '',
    openrouterModel: 'qwen/qwen3-235b-a22b-thinking-2507:free',
    ollamaMode: 'local',
    ollamaLocalModel: 'llama3.1',
    ollamaLocalModels: ['llama3.1'],
    ollamaCloudModel: 'glm-5',
    ollamaCloudApiKey: '',
    ollamaEndpoint: 'http://localhost:11434'
  }
};

// --- Firestore Data Converters ---
const dictionaryConverter = {
  toFirestore: (data: DictionaryField) => data,
  fromFirestore: (snap: QueryDocumentSnapshot) => snap.data() as DictionaryField
};

interface OrderDocument {
  metadata: OrderMetadata;
  items: EquipmentItem[];
  createdAt: number;
}

const orderConverter = {
  toFirestore: (data: OrderDocument) => data,
  fromFirestore: (snap: QueryDocumentSnapshot) => snap.data() as OrderDocument
};

// --- Firebase Init Helpers ---
type FirebaseStorage = { app: FirebaseApp; db: Firestore; configKey: string };
let activeFirebase: FirebaseStorage | null = null;
let firebaseInstance = 0;

const firebaseOptions = (cfg: DBConfig): FirebaseOptions | null =>
  cfg.type === 'firebase' && cfg.firebaseApiKey && cfg.firebaseProjectId ? {
    apiKey: cfg.firebaseApiKey,
    authDomain: cfg.firebaseAuthDomain,
    projectId: cfg.firebaseProjectId,
    storageBucket: cfg.firebaseStorageBucket,
    messagingSenderId: cfg.firebaseMessagingSenderId,
    appId: cfg.firebaseAppId,
  } : null;

const initFirebase = (options: FirebaseOptions): FirebaseStorage => {
  // Own named instances only; never reuse or delete another integration's app.
  const app = initializeApp(options, `normalizer-storage-${++firebaseInstance}`);
  try {
    return { app, db: getFirestore(app), configKey: JSON.stringify(options) };
  } catch (error) {
    void deleteApp(app).catch(() => undefined);
    throw error;
  }
};

const getFirebase = (config: DBConfig): Firestore | null => {
  const options = firebaseOptions(config);
  if (!options) return null;
  if (activeFirebase?.configKey === JSON.stringify(options)) return activeFirebase.db;
  try {
    const previous = activeFirebase;
    activeFirebase = initFirebase(options);
    if (previous) void deleteApp(previous.app).catch(() => undefined);
    return activeFirebase.db;
  } catch {
    return null;
  }
};

// --- Config Management ---

// Keep the legacy Base64 format for settings compatibility. It is not encryption.
const encodeConfig = (config: DBConfig): string => btoa(encodeURIComponent(JSON.stringify(config)));

const publicConfig = (config: DBConfig): DBConfig => ({
  ...config, ktru44Token: '', ktru44ShortToken: '',
  llm: { ...config.llm, ...NO_LLM_KEYS },
});

const decodeConfig = (encoded: string): DBConfig => {
  const raw = JSON.parse(decodeURIComponent(atob(encoded)));
  const config = {
    ...DEFAULT_CONFIG,
    ...Object.fromEntries(Object.keys(DEFAULT_CONFIG).filter(k => raw[k] !== undefined).map(k => [k, raw[k]])),
    llm: {
      ...DEFAULT_CONFIG.llm,
      ...Object.fromEntries(Object.keys(DEFAULT_CONFIG.llm).filter(k => raw.llm?.[k] !== undefined).map(k => [k, raw.llm[k]])),
    },
  };
  return publicConfig(config);
};

/** Persist only non-secret settings; credentials stay in this tab until reload. */
export const saveDbConfig = async (config: DBConfig) => {
  sessionKeys = {
    googleApiKey: config.llm.googleApiKey,
    openrouterApiKey: config.llm.openrouterApiKey,
    ollamaCloudApiKey: config.llm.ollamaCloudApiKey,
    ktru44Token: config.ktru44Token,
    ktru44ShortToken: config.ktru44ShortToken,
  };
  localStorage.setItem(DB_CONFIG_KEY, encodeConfig(publicConfig(config)));

  const options = firebaseOptions(config);
  if (activeFirebase && (!options || activeFirebase.configKey !== JSON.stringify(options))) {
    const previous = activeFirebase;
    activeFirebase = null;
    await deleteApp(previous.app).catch(() => undefined);
  }
};

export const getDbConfig = (): DBConfig => {
  const stored = localStorage.getItem(DB_CONFIG_KEY);
  let config = DEFAULT_CONFIG;
  if (stored) {
    try {
      config = decodeConfig(stored);
      const sanitized = encodeConfig(config);
      if (sanitized !== stored) localStorage.setItem(DB_CONFIG_KEY, sanitized);
    } catch {
      console.warn('Не удалось прочитать сохранённые настройки.');
    }
  }
  const { ktru44Token, ktru44ShortToken, ...llmKeys } = sessionKeys;
  return { ...config, ktru44Token, ktru44ShortToken, llm: { ...config.llm, ...llmKeys } };
};

export const importConfigFromText = (encoded: string): DBConfig => {
  try {
    return decodeConfig(encoded);
  } catch {
    throw new Error("Не удалось прочитать файл настроек.");
  }
};

export const exportConfigToFile = (config: DBConfig) => {
  const encoded = encodeConfig(publicConfig(config));
  const blob = new Blob([encoded], { type: 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `db_config_${config.type}.conf`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};

// --- Network / API Helpers ---

// VITE_API_URL is public build/runtime configuration, never a secret.
export const buildApiUrl = (config: Pick<DBConfig, 'host' | 'port'>) => {
  const configuredUrl = import.meta.env.VITE_API_URL?.trim();
  if (configuredUrl && config.host === DEFAULT_CONFIG.host && config.port === DEFAULT_CONFIG.port) {
    return configuredUrl.replace(/\/+$/, '');
  }
  return `http://${config.host}:${config.port}`;
};

export const getApiUrl = () => buildApiUrl(getDbConfig());

const handleNetworkError = (e: any, url: string) => {
   const isHttps = window.location.protocol === 'https:';
   const targetPort = url.split(':')[2]?.split('/')[0];
   const isLikelyDbPort = ['5432', '6432', '16372', '3306', '27017'].includes(targetPort);

   if (e.message === 'Failed to fetch' || e.name === 'TypeError') {
     if (isLikelyDbPort) {
        return new Error(
          `🛑 ОШИБКА РЕЖИМА:\n` +
          `Вы пытаетесь подключиться к порту базы данных (${targetPort}) напрямую.\n` +
          `Для работы без бэкенда переключите режим на "Google Firebase" в настройках.`
        );
     }
     if (isHttps && url.startsWith('http:')) {
       return new Error(`🛑 БЛОКИРОВКА БРАУЗЕРА (Mixed Content):\nСайт на HTTPS не может обращаться к HTTP API.`);
     }
     return new Error(`🛑 ОШИБКА СОЕДИНЕНИЯ:\nСервер API по адресу ${url} недоступен.`);
   }
   return e;
};

// --- Local Database (Dexie) ---

export const normalizeDictionaryValues = (value: unknown): string => {
  if (Array.isArray(value)) return value.filter(v => typeof v === 'string').join('; ');
  return typeof value === 'string' ? value : '';
};

export interface CategoryMetadata {
  category: EquipmentCategory;
  ktruIndex: string;
}

export class AppDatabase extends Dexie {
  dictionary!: Table<DictionaryField>;
  orders!: Table<{ metadata: OrderMetadata; items: EquipmentItem[] }>;
  categoryMetadata!: Table<CategoryMetadata>;

  constructor() {
    super('KtruProcurementSystem');
    (this as any).version(6).stores({
      dictionary: '[category+fieldName], category, unit, values',
      orders: 'metadata.processingId, metadata.timestamp, metadata.customerInn',
      categoryMetadata: 'category'
    });

    (this as any).on('populate', () => {
      const initialFields: DictionaryField[] = [];
      Object.entries(CATEGORIES_CONFIG).forEach(([category, fields]) => {
        fields.forEach(field => {
          initialFields.push({ category: category as EquipmentCategory, fieldName: field, isActive: true });
        });
      });
      this.dictionary.bulkAdd(initialFields);
      const initialMetadata: CategoryMetadata[] = Object.entries(CATEGORY_KTRU_INDICES).map(([cat, index]) => ({
        category: cat as EquipmentCategory,
        ktruIndex: index
      }));
      this.categoryMetadata.bulkAdd(initialMetadata);
    });
  }
}

export const db = new AppDatabase();

// --- Unified Remote Data Access ---

export const fetchDictionaryFromPostgres = async (): Promise<DictionaryField[]> => {
  const config = getDbConfig();

  if (config.type === 'firebase') {
    const currentDb = getFirebase(config);
    if (!currentDb) throw new Error("Firebase не инициализирован. Проверьте настройки.");
    
    const dictRef = collection(currentDb, "dictionary").withConverter(dictionaryConverter);
    const querySnapshot = await getDocs(dictRef);
    
    return querySnapshot.docs.map(doc => {
      const field = doc.data();
      return { ...field, values: normalizeDictionaryValues(field.values) };
    });
  }

   const apiUrl = getApiUrl();
   try {
      const controller = new AbortController();
      const id = setTimeout(() => controller.abort(), 5000);
      const response = await fetch(`${apiUrl}/dictionary`, { signal: controller.signal });
      clearTimeout(id);
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      const data = await response.json();
      if (!Array.isArray(data)) return [];
      console.log('[DB] Loaded from Postgres:', data.length, 'fields');
      console.log('[DB] Sample:', data.slice(0, 3).map(d => ({ field_name: d.field_name, unit: d.unit, possible_values: d.possible_values?.substring(0, 30) })));
      return data.map((item: any) => ({
        category: item.category,
        fieldName: item.fieldName || item.field_name || item.field || '',
        isActive: item.isActive ?? item.is_active ?? true,
        unit: item.unit || null,
        values: normalizeDictionaryValues(item.possible_values ?? item.possibleValues)
      })).filter((d: DictionaryField) => d.category && d.fieldName);
   } catch (e: any) {
     throw handleNetworkError(e, apiUrl);
   }
};

const parseApiTimestamp = (value: string): number =>
  Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);

export const fetchOrdersFromPostgres = async (startDate: number, endDate: number): Promise<{ metadata: OrderMetadata; items: EquipmentItem[] }[]> => {
  const config = getDbConfig();

  if (config.type === 'firebase') {
    const currentDb = getFirebase(config);
    if (!currentDb) return []; 

    const ordersRef = collection(currentDb, "orders").withConverter(orderConverter);
    const q = query(
      ordersRef, 
      where("metadata.timestamp", ">=", startDate),
      where("metadata.timestamp", "<=", endDate)
    );
    
    try {
      const querySnapshot = await getDocs(q);
      return querySnapshot.docs.map(doc => {
        const data = doc.data();
        return {
          metadata: data.metadata,
          items: data.items
        };
      });
    } catch (e) {
      console.error("Ошибка получения заказов из Firebase:", e);
      return [];
    }
  }

  const apiUrl = getApiUrl();
  try {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), 10000);
    const startDateStr = new Date(startDate).toISOString().split('T')[0];
    const endDateStr = new Date(endDate).toISOString().split('T')[0];
    const response = await fetch(`${apiUrl}/orders?start_date=${startDateStr}&end_date=${endDateStr}&limit=1000`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal
    });
    clearTimeout(id);
    if (!response.ok) throw new Error(`Ошибка сервера: ${response.statusText}`);
    const data = await response.json();
    return data.map((row: any) => ({
      metadata: {
        processingId: row.processing_id,
        sourceFile: row.source_file,
        timestamp: row.processing_date ? parseApiTimestamp(row.processing_date) : Date.now(),
        customerName: row.customer_name,
        customerInn: row.customer_inn,
        customerAddress: row.customer_address,
        docDate: row.doc_date,
        tokenUsage: row.token_usage,
        otherDetails: row.other_details
      },
      items: (row.items || []).map((item: any) => ({
        ...item,
        ktruCode: item.ktruCode || item.ktru_code || ''
      }))
    }));
  } catch (e: any) {
    console.warn("Не удалось получить данные с удаленного сервера:", e.message);
    return []; 
  }
};

export const syncWithPostgres = async (data: any) => {
  const config = getDbConfig();

  if (config.type === 'firebase') {
    const currentDb = getFirebase(config);
    if (!currentDb) {
       console.error("Firebase не готов к синхронизации.");
       return false;
    }

    try {
      if (data.action === 'schema_update') {
        const allDict = await (new AppDatabase()).dictionary.toArray();
        const dictRef = collection(currentDb, "dictionary").withConverter(dictionaryConverter);
        
        const promises = allDict.map(item => {
            const docId = `${item.category}_${item.fieldName}`.replace(/[^a-zA-Z0-9]/g, '_');
            return setDoc(doc(dictRef, docId), item);
        });
        
        await Promise.all(promises);
        return true;
      }

      if (data.metadata && data.items) {
        const orderData: OrderDocument = {
          metadata: data.metadata,
          items: data.items,
          createdAt: Date.now()
        };
        
        const ordersRef = collection(currentDb, "orders").withConverter(orderConverter);
        await addDoc(ordersRef, orderData);
        return true;
      }
      return false;
    } catch (e) {
      console.error("Ошибка синхронизации Firebase:", e);
      return false;
    }
  }

  const apiUrl = getApiUrl();
  try {
    if (data.action === 'schema_update') return;

    if (data.metadata && data.items) {
      const payload = {
        processing_id: data.metadata.processingId,
        source_file: data.metadata.sourceFile,
        doc_date: data.metadata.docDate,
        customer_name: data.metadata.customerName,
        customer_inn: data.metadata.customerInn,
        customer_address: data.metadata.customerAddress,
        other_details: data.metadata.otherDetails,
        token_usage: data.metadata.tokenUsage,
        items: data.items.map((item: EquipmentItem) => ({
          category: item.category,
          name: item.name,
          ktru_code: item.ktruCode,
          quantity: item.quantity,
          characteristics: item.characteristics
        })),
        total_quantity: data.items.reduce((sum: number, i: EquipmentItem) => sum + i.quantity, 0)
      };
      const response = await fetch(`${apiUrl}/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) {
        console.error(`Ошибка записи в БД: ${response.status} ${response.statusText}`);
        return false;
      }
      return true;
    }
    return false;
  } catch (error: any) {
    const enrichedError = handleNetworkError(error, apiUrl);
    console.error("Ошибка синхронизации с PostgreSQL:", enrichedError.message);
    return false; 
  }
};

export const clearRemoteDatabase = async () => {
  const config = getDbConfig();
  if (config.type === 'firebase') {
     throw new Error("Массовая очистка Firestore с клиента запрещена. Используйте консоль Firebase.");
  }

  const apiUrl = getApiUrl();
  try {
     const response = await fetch(`${apiUrl}/database/clear`, { method: 'DELETE' });
     if (!response.ok) throw new Error(`Не удалось очистить удалённую базу (HTTP ${response.status})`);
     return true;
  } catch (e) {
    throw handleNetworkError(e, apiUrl);
  }
};

export const saveDictionaryToPostgres = async (dictionary: DictionaryField[]) => {
  const config = getDbConfig();
  if (config.type === 'firebase') {
    throw new Error('Сохранение справочника поддерживается только для Postgres (REST).');
  }

  const apiUrl = getApiUrl();
  try {
    const payload = dictionary.map(d => ({
      category: d.category,
      field_name: d.fieldName,
      is_active: d.isActive,
      unit: d.unit || null,
      possible_values: normalizeDictionaryValues(d.values) || null
    }));

    console.log('[saveDictionaryToPostgres] payload sample:', payload.filter(p => p.unit || p.possible_values).slice(0, 3));
    console.log('[saveDictionaryToPostgres] total fields:', payload.length);
    console.log('[saveDictionaryToPostgres] fields with unit:', payload.filter(p => p.unit).length);
    console.log('[saveDictionaryToPostgres] fields with possible_values:', payload.filter(p => p.possible_values).length);

    const response = await fetch(`${apiUrl}/dictionary/bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Ошибка сохранения в БД: ${response.status} ${text}`);
    }

    return true;
  } catch (e: any) {
    const enrichedError = handleNetworkError(e, apiUrl);
    throw new Error(enrichedError.message);
  }
};

/**
 * Вызывается кнопкой "Проверить соединение" в App.tsx
 */
export const checkConnection = async (config?: DBConfig): Promise<{ ok: boolean; message: string }> => {
  const cfg = config || getDbConfig();

  if (cfg.type === 'firebase') {
    const options = firebaseOptions(cfg);
    if (!options) {
      return { ok: false, message: "Не удалось инициализировать Firebase SDK. Проверьте API Key и Project ID." };
    }
    let probe: FirebaseStorage | undefined;
    try {
      // A settings check may target an unsaved project. Do not replace active storage.
      const currentDb = activeFirebase?.configKey === JSON.stringify(options)
        ? activeFirebase.db : (probe = initFirebase(options)).db;
      const dictRef = collection(currentDb, "dictionary");
      await getDocs(query(dictRef, where("isActive", "==", true)));
      return { ok: true, message: `Успех! Соединение с Firestore (${cfg.firebaseProjectId}) установлено.` };
    } catch (e: any) {
      if (e.code === 'permission-denied') {
        return { ok: false, message: "Доступ запрещен. Проверьте 'Rules' в Firebase Console." };
      }
      return { ok: false, message: `Ошибка связи [${e.code || 'unknown'}]` };
    } finally {
      if (probe) await deleteApp(probe.app).catch(() => undefined);
    }
  }

  const apiUrl = buildApiUrl(cfg);
  try {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), 4000);
    const response = await fetch(`${apiUrl}/dictionary`, { method: 'GET', signal: controller.signal });
    clearTimeout(id);

    if (response.ok) {
      return { ok: true, message: "API доступно (Postgres)" };
    } else {
      return { ok: false, message: `Сервер ответил ошибкой: ${response.status}` };
    }
  } catch (e: any) {
    const errorMsg = e.message || '';
    const targetPort = cfg.port;
    const isLikelyDbPort = ['5432', '6432', '16372', '3306', '27017'].includes(targetPort);
    
    if (errorMsg === 'Failed to fetch' || errorMsg.includes('fetch')) {
      if (isLikelyDbPort) {
        return { 
          ok: false, 
          message: `Не удалось подключиться к ${cfg.host}:${cfg.port}.\n\nДля подключения к PostgreSQL нужен REST API бэкенд на этом хосте.\n\nВозможные причины:\n• Бэкенд не запущен\n• Неверный IP/порт\n• Брандмауэр блокирует соединение` 
        };
      }
      return { 
        ok: false, 
        message: `Сервер недоступен: ${cfg.host}:${cfg.port}\n\nПроверьте IP адрес и порт.` 
      };
    }
    return { ok: false, message: errorMsg };
  }
};
