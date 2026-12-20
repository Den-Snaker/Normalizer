import { expect, it, vi } from 'vitest';
import { prepareFileForProvider } from '../services/parsers';

const mocks = vi.hoisted(() => ({ getDocument: vi.fn(), worker: { workerSrc: '' } }));
vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: mocks.worker, getDocument: mocks.getDocument }));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/assets/local-worker.mjs' }));

function fixtureFile(name: string) {
  const file = new File(['mock document'], name);
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new ArrayBuffer(16) });
  return file;
}

function mockPdf(textByPage: string[]) {
  const render = vi.fn(() => ({ promise: Promise.resolve() }));
  const destroy = vi.fn();
  const getPage = vi.fn(async (pageNumber: number) => ({
    getTextContent: async () => ({ items: [{ str: textByPage[pageNumber - 1] }] }),
    getViewport: () => ({ width: 100, height: 100 }),
    render,
  }));
  mocks.getDocument.mockReturnValueOnce({
    promise: Promise.resolve({ numPages: textByPage.length, getPage }),
    destroy,
  });
  return { render, destroy };
}

function mockCanvas() {
  const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as any);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,dGVzdA==');
  return context;
}

it('keeps every page of a text PDF, even beyond the image page limit', async () => {
  const { render, destroy } = mockPdf(['Ноутбук', '2', '3', '4', '5', 'Монитор']);
  const output = await prepareFileForProvider(fixtureFile('document.PDF'), 'ollama');
  expect(output).toBe('[Тип файла: PDF]\n' +
    ['Ноутбук', '2', '3', '4', '5', 'Монитор'].map((text, i) => `--- Страница ${i + 1} ---\n${text}`).join('\n'));
  expect(render).not.toHaveBeenCalled();
  expect(destroy).toHaveBeenCalledOnce();
  expect(mocks.worker.workerSrc).toBe('/assets/local-worker.mjs');
  expect(mocks.getDocument).toHaveBeenCalledWith(expect.objectContaining({ isEvalSupported: false }));
});

it('rejects a mixed PDF instead of returning just its text cover', async () => {
  const { render, destroy } = mockPdf(['Обложка', '   ']);
  await expect(prepareFileForProvider(fixtureFile('mixed.pdf'), 'ollama'))
    .rejects.toThrow(/Gemini.*OCR/);
  expect(render).not.toHaveBeenCalled();
  expect(destroy).toHaveBeenCalledOnce();
});

it('rejects a six-page scan before rasterizing or dropping any pages', async () => {
  const { render, destroy } = mockPdf(Array(6).fill(''));
  const canvas = mockCanvas();
  await expect(prepareFileForProvider(fixtureFile('long-scan.pdf'), 'openrouter'))
    .rejects.toThrow(/6 страниц.*лимит.*5/);
  expect(canvas).not.toHaveBeenCalled();
  expect(render).not.toHaveBeenCalled();
  expect(destroy).toHaveBeenCalledOnce();
});

it('renders every page of a five-page scan', async () => {
  const { render, destroy } = mockPdf(Array(5).fill(''));
  mockCanvas();
  const images = await prepareFileForProvider(fixtureFile('scan.pdf'), 'openrouter');
  expect(Array.isArray(images)).toBe(true);
  expect(images).toHaveLength(5);
  expect(render).toHaveBeenCalledTimes(5);
  expect(destroy).toHaveBeenCalledOnce();
});

it('sends a Google PDF directly as inline PDF data without opening PDF.js', async () => {
  const previousCalls = mocks.getDocument.mock.calls.length;
  await expect(prepareFileForProvider(fixtureFile('document.pdf'), 'google'))
    .resolves.toEqual({ mimeType: 'application/pdf', data: btoa('mock document') });
  expect(mocks.getDocument).toHaveBeenCalledTimes(previousCalls);
});

it('parses synthetic XLSX rows with the bundled spreadsheet reader', async () => {
  const XLSX = await import('xlsx');
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Ноутбук', 2]]));
  const file = new File(['test'], 'order.xlsx');
  Object.defineProperty(file, 'arrayBuffer', { value: async () => XLSX.write(book, { type: 'array', bookType: 'xlsx' }) });
  await expect(prepareFileForProvider(file, 'google')).resolves.toContain('Ноутбук | 2');
});

it('rejects empty and unsupported files without invoking any provider', async () => {
  await expect(prepareFileForProvider(new File([], 'empty.pdf'), 'google')).rejects.toThrow('Файл пуст');
  await expect(prepareFileForProvider(fixtureFile('document.bin'), 'ollama')).rejects.toThrow('Формат файла');
  expect(fetch).not.toHaveBeenCalled();
});
