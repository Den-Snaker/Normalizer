import { expect, it, vi } from 'vitest';
import { prepareFileForProvider } from '../services/parsers';

const mocks = vi.hoisted(() => ({
  getDocument: vi.fn(),
  worker: { workerSrc: '' },
  extractDocx: vi.fn(),
  extractMsg: vi.fn(),
  ops: {
    paintImageMaskXObject: 83, paintImageMaskXObjectGroup: 84,
    paintImageXObject: 85, paintInlineImageXObject: 86,
    paintInlineImageXObjectGroup: 87, paintImageXObjectRepeat: 88,
    paintImageMaskXObjectRepeat: 89, paintSolidColorImageMask: 90,
  },
}));
vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: mocks.worker, getDocument: mocks.getDocument, OPS: mocks.ops }));
vi.mock('mammoth', () => ({ default: { extractRawText: mocks.extractDocx } }));
vi.mock('msgreader', () => ({ default: class { getFileData() { return mocks.extractMsg(); } } }));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/assets/local-worker.mjs' }));

function fixtureFile(name: string) {
  const file = new File(['mock document'], name);
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new ArrayBuffer(16) });
  return file;
}

function mockPdf(textByPage: string[], opsByPage: number[][] = []) {
  const render = vi.fn((_options: { viewport: { width: number; height: number } }) => ({ promise: Promise.resolve() }));
  const destroy = vi.fn();
  const getPage = vi.fn(async (pageNumber: number) => ({
    getTextContent: async () => ({ items: [{ str: textByPage[pageNumber - 1] }] }),
    getOperatorList: async () => ({ fnArray: opsByPage[pageNumber - 1] ?? [] }),
    getViewport: ({ scale }: { scale: number }) => ({ width: 595 * scale, height: 842 * scale }),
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

it('renders a scan even when a footer provides extractable text', async () => {
  const { render } = mockPdf(['Страница 1'], [[mocks.ops.paintImageXObject]]);
  mockCanvas();
  await expect(prepareFileForProvider(fixtureFile('stamped.pdf'), 'ollama')).resolves.toHaveLength(1);
  expect(render).toHaveBeenCalledOnce();
  const viewport = render.mock.calls[0]?.[0]?.viewport;
  expect(viewport?.height).toBeCloseTo(2048);
  expect(viewport?.width).toBeGreaterThan(595);
});

it('renders all pages of a mixed PDF, including the text cover', async () => {
  const { render, destroy } = mockPdf(['Обложка', '   ']);
  mockCanvas();
  await expect(prepareFileForProvider(fixtureFile('mixed.pdf'), 'ollama')).resolves.toHaveLength(2);
  expect(render).toHaveBeenCalledTimes(2);
  expect(destroy).toHaveBeenCalledOnce();
});

it('rejects a mixed PDF over the raster limit, even with text on every page', async () => {
  const { render, destroy } = mockPdf(Array(6).fill('Штамп'), [[], [], [], [], [], [mocks.ops.paintInlineImageXObject]]);
  await expect(prepareFileForProvider(fixtureFile('mixed-long.pdf'), 'ollama'))
    .rejects.toThrow(/6 страниц.*лимит.*5/);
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

it('rejects binary DOC and asks for conversion', async () => {
  await expect(prepareFileForProvider(fixtureFile('order.DOC'), 'ollama')).rejects.toThrow(/DOC.*пересохраните.*DOCX/i);
});

it('rejects a DOCX with no extractable text', async () => {
  mocks.extractDocx.mockResolvedValueOnce({ value: '\n ' });
  await expect(prepareFileForProvider(fixtureFile('empty.docx'), 'google')).rejects.toThrow(/нет.*текста/i);
});

it('rejects an MSG with no extractable text', async () => {
  mocks.extractMsg.mockReturnValueOnce({ body: ' ', subject: ' ', recipients: [{}], attachments: [{}] });
  await expect(prepareFileForProvider(fixtureFile('empty.msg'), 'google')).rejects.toThrow(/нет.*текста/i);
});

it('rejects an XLSX with no nonblank cells', async () => {
  const XLSX = await import('xlsx');
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([[' ']]));
  const file = new File(['test'], 'empty.xlsx');
  Object.defineProperty(file, 'arrayBuffer', { value: async () => XLSX.write(book, { type: 'array', bookType: 'xlsx' }) });
  await expect(prepareFileForProvider(file, 'google')).rejects.toThrow(/нет.*данных/i);
});
