import mammoth from 'mammoth';
import MsgReader from 'msgreader';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { LLMProvider } from '../types';

export type InlineFile = { data: string; mimeType: string };

const MIME_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
};

const loadXlsx = () => import('xlsx');

const toInlineFile = (file: File, mimeType: string): Promise<InlineFile> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const data = result.split(',')[1];
      if (!data) reject(new Error('Файл пуст или не удалось прочитать его содержимое.'));
      else resolve({ data, mimeType });
    };
    reader.onerror = () => reject(new Error('Не удалось прочитать файл.'));
    reader.onabort = () => reject(new Error('Чтение файла прервано.'));
    reader.readAsDataURL(file);
  });

const MAX_SCAN_PAGES = 5;

const extractPdfTextPages = async (pdf: PDFDocumentProxy): Promise<string[]> => {
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const text = content.items.map(item => 'str' in item ? item.str : '').join(' ').trim();
    if (text) pages.push(`--- Страница ${i} ---\n${text}`);
  }
  return pages;
};

const renderPdfImages = async (pdf: PDFDocumentProxy): Promise<InlineFile[]> => {
  const images: InlineFile[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const size = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(1, 2048 / Math.max(size.width, size.height)) });
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error('В браузере нет поддержки Canvas.');
    canvas.width = Math.max(1, Math.ceil(viewport.width));
    canvas.height = Math.max(1, Math.ceil(viewport.height));
    await page.render({ canvasContext: context, viewport }).promise;
    images.push({ data: canvas.toDataURL('image/jpeg', 0.7).split(',')[1], mimeType: 'image/jpeg' });
  }
  return images;
};

export const prepareFileForProvider = async (
  file: File,
  provider: LLMProvider,
): Promise<string | InlineFile | InlineFile[]> => {
  const ext = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase() || '';
  if (!file.size) throw new Error('Файл пуст.');
  if (ext === 'pdf' && provider !== 'google') {
    const pdfjs = await import('pdfjs-dist');
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
    const loadingTask = pdfjs.getDocument({
      data: await file.arrayBuffer(),
      useWorkerFetch: false,
      isEvalSupported: false,
    });
    try {
      const pdf = await loadingTask.promise;
      const pagesWithText = await extractPdfTextPages(pdf);
      if (pagesWithText.length === pdf.numPages && pagesWithText.length > 0) {
        return `[Тип файла: PDF]\n${pagesWithText.join('\n')}`;
      }
      if (pagesWithText.length > 0) {
        throw new Error('В PDF есть страницы с текстом и страницы без извлекаемого текста. ' +
          'Выберите Google Gemini или распознайте сканированные страницы с помощью OCR и загрузите PDF заново.');
      }
      if (pdf.numPages > MAX_SCAN_PAGES) {
        throw new Error(`В PDF без извлекаемого текста ${pdf.numPages} страниц; лимит — ${MAX_SCAN_PAGES}. ` +
          `Выберите Google Gemini или разделите файл на части по ${MAX_SCAN_PAGES} страниц.`);
      }
      return await renderPdfImages(pdf);
    } finally {
      await loadingTask.destroy();
    }
  }

  if (ext === 'txt') {
    const text = await file.text();
    if (!text.trim()) throw new Error('В файле нет текста.');
    return text;
  }

  // Обработка DOCX (Microsoft Word)
  if (ext === 'docx') {
    try {
      const arrayBuffer = await file.arrayBuffer();
      const result = await mammoth.extractRawText({ arrayBuffer });
      return `[Тип файла: DOCX]\n${result.value}`;
    } catch (e: any) {
      throw new Error(`Ошибка чтения DOCX: ${e.message}`);
    }
  }

  // Обработка DOC (Legacy Microsoft Word 97-2003)
  if (ext === 'doc') {
    try {
      const arrayBuffer = await file.arrayBuffer();
      const decoder = new TextDecoder('windows-1251');
      const rawText = decoder.decode(arrayBuffer);
      const cleanText = rawText.replace(/[^а-яА-ЯёЁa-zA-Z0-9\s\.,\-:;%\/№"()]/g, ' ');
      const finalString = cleanText.replace(/\s+/g, ' ').trim();
      
      if (finalString.length < 50) {
        throw new Error("Не удалось извлечь текст (файл может быть изображением внутри документа)");
      }

      return `[Тип файла: DOC (экспериментальное чтение)]\n${finalString}`;
    } catch (e: any) {
      throw new Error(`Ошибка чтения DOC: ${e.message}. Попробуйте пересохранить файл в DOCX.`);
    }
  }

  // Обработка MSG (Outlook)
  if (ext === 'msg') {
    try {
      const arrayBuffer = await file.arrayBuffer();
      const uint8Array = new Uint8Array(arrayBuffer);
      const reader = new MsgReader(uint8Array);
      const fileData = reader.getFileData();
      if (fileData.error) throw new Error(fileData.error);
      
      let content = `[Тип файла: MSG]\n`;
      if (fileData.subject) content += `Тема: ${fileData.subject}\n`;
      if (fileData.senderName) content += `От: ${fileData.senderName}\n`;
      if (fileData.recipients && fileData.recipients.length > 0) {
        content += `Кому: ${fileData.recipients.map((r: any) => r.name || r.email).join(', ')}\n`;
      }
      content += `\n${fileData.body || ''}`;
      
      return content;
    } catch (e: any) {
      throw new Error(`Ошибка чтения MSG: ${e.message}`);
    }
  }

  // Обработка XLS/XLSX
  if (ext === 'xls' || ext === 'xlsx') {
    try {
      const XLSX = await loadXlsx();
      const arrayBuffer = await file.arrayBuffer();
      const wb = XLSX.read(arrayBuffer, { type: 'array' });
      const lines: string[] = [];
      wb.SheetNames.forEach(sheetName => {
        const ws = wb.Sheets[sheetName];
        const rows: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1 });
        rows.forEach(row => {
          const text = row
            .map(cell => (cell === null || cell === undefined) ? '' : String(cell))
            .map(cell => cell.trim())
            .filter(Boolean)
            .join(' | ');
          if (text) lines.push(text);
        });
      });
      return `[Тип файла: XLSX]\n${lines.join('\n')}`;
    } catch (e: any) {
      throw new Error(`Ошибка чтения XLS/XLSX: ${e.message}`);
    }
  }

  const mimeType = Object.hasOwn(MIME_TYPES, ext) ? MIME_TYPES[ext] : '';
  if (mimeType) return toInlineFile(file, mimeType);
  throw new Error('Формат файла не поддерживается.');
};
