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

it('keeps short, readable PDFs as text and never uses a remote worker', async () => {
  const getTextContent = vi.fn(async () => ({ items: [{ str: 'Ноутбук' }] }));
  const destroy = vi.fn();
  const render = vi.fn();
  mocks.getDocument.mockReturnValueOnce({
    promise: Promise.resolve({ numPages: 1, getPage: async () => ({ getTextContent, render }) }),
    destroy,
  });
  const output = await prepareFileForProvider(fixtureFile('document.PDF'), 'ollama');
  expect(output).toContain('Ноутбук');
  expect(render).not.toHaveBeenCalled();
  expect(destroy).toHaveBeenCalledOnce();
  expect(mocks.worker.workerSrc).toBe('/assets/local-worker.mjs');
  expect(mocks.getDocument).toHaveBeenCalledWith(expect.objectContaining({ isEvalSupported: false }));
});

it('renders at most five pages when a PDF has no text', async () => {
  const render = vi.fn(() => ({ promise: Promise.resolve() }));
  const destroy = vi.fn();
  const getPage = vi.fn(async () => ({
    getTextContent: async () => ({ items: [] }),
    getViewport: () => ({ width: 100, height: 100 }),
    render,
  }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as any);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,dGVzdA==');
  mocks.getDocument.mockReturnValueOnce({ promise: Promise.resolve({ numPages: 7, getPage }), destroy });

  const images = await prepareFileForProvider(fixtureFile('image.pdf'), 'openrouter');
  expect(Array.isArray(images)).toBe(true);
  expect(images).toHaveLength(5);
  expect(render).toHaveBeenCalledTimes(5);
  expect(destroy).toHaveBeenCalledOnce();
});

it('sends a Google PDF directly as inline PDF data', async () => {
  await expect(prepareFileForProvider(fixtureFile('document.pdf'), 'google'))
    .resolves.toMatchObject({ mimeType: 'application/pdf', data: expect.any(String) });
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
