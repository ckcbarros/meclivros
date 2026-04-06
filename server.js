const express = require('express');
const path = require('path');
const { chromium } = require('playwright');

const app = express();
const PORT = 3456;
const BASE_URL = 'https://meclivros.mec.gov.br';
const API_BASE = `${BASE_URL}/api/backend`;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── Browser state ──────────────────────────────────────────
let browser = null;
let context = null;
let page = null;
let sessionStatus = 'initializing'; // initializing | ready | error
let sessionMessage = 'Iniciando sessão com MEC Livros...';

// ── Sequential lock (Playwright page is single-threaded) ───
let queue = Promise.resolve();
function withLock(fn) {
  const next = queue.then(() => fn());
  queue = next.catch(() => {});
  return next;
}

// ── Response interceptor ───────────────────────────────────
function waitForResponse(urlFragment, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      page.off('response', handler);
      reject(new Error(`Timeout: nenhuma resposta para "${urlFragment}" em ${timeoutMs}ms`));
    }, timeoutMs);

    async function handler(response) {
      if (response.url().includes(urlFragment) && response.status() === 200) {
        clearTimeout(timer);
        page.off('response', handler);
        try {
          resolve(await response.json());
        } catch (e) {
          reject(new Error('Resposta não é JSON válido'));
        }
      }
    }

    page.on('response', handler);
  });
}

// ── Navigate and capture a specific API response ───────────
// Usa reload() para a homepage (preserva cookies/localStorage do CF)
// Para outras rotas, tenta navegação direta.
async function navigateAndCapture(targetUrl, apiFragment, waitMs = 4000) {
  console.log(`[navigate] ${targetUrl} → esperando ${apiFragment}`);

  const isHomepage = targetUrl === BASE_URL || targetUrl === BASE_URL + '/';

  const [data] = await Promise.all([
    waitForResponse(apiFragment),
    (async () => {
      if (isHomepage && page.url().startsWith(BASE_URL)) {
        // Reload preserva o estado CF — não volta ao about:blank
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
      } else {
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      }
      await page.waitForTimeout(waitMs);
    })(),
  ]);
  return data;
}

// ── Init browser ───────────────────────────────────────────
async function initSession() {
  console.log('🚀 Iniciando browser...');

  const chromePath = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({
    executablePath: chromePath,
    headless: true,
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
    ],
  });

  context = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    locale: 'pt-BR',
  });

  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
  });

  page = await context.newPage();

  // Desativa cache do browser para garantir que cada navegação dispare requisições reais
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });

  console.log('📡 Carregando sessão em meclivros.mec.gov.br...');
  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(5000);

  const title = await page.title();
  if (title.toLowerCase().includes('moment') || title.toLowerCase().includes('momento')) {
    throw new Error('Cloudflare challenge não resolvido na homepage');
  }

  sessionStatus = 'ready';
  sessionMessage = `Sessão ativa — página carregada: "${title}"`;
  console.log(`✅ ${sessionMessage}`);
}

// ── REST endpoints ─────────────────────────────────────────

app.get('/status', (req, res) => {
  res.json({ status: sessionStatus, message: sessionMessage });
});

// Recomendações em alta
app.get('/proxy/recommendations/trending', async (req, res) => {
  try {
    const data = await withLock(() =>
      navigateAndCapture(BASE_URL, '/api/backend/recommendations/trending')
    );
    res.json(data);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Seções da homepage
app.get('/proxy/home/sections', async (req, res) => {
  try {
    const data = await withLock(() =>
      navigateAndCapture(BASE_URL, '/api/backend/home/sections')
    );
    res.json(data);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Coleções
app.get('/proxy/collections', async (req, res) => {
  try {
    const data = await withLock(() =>
      navigateAndCapture(BASE_URL, '/api/backend/collections')
    );
    res.json(data);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Busca de livros
app.get('/proxy/books/search', async (req, res) => {
  const { query = '', page: pageNum = 1, limit = 20, category = '' } = req.query;
  const searchUrl = query
    ? `${BASE_URL}/search?search=${encodeURIComponent(query)}`
    : `${BASE_URL}/search`;
  try {
    const data = await withLock(() =>
      navigateAndCapture(searchUrl, '/api/backend/books/search', 5000)
    );
    res.json(data);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Categorias
app.get('/proxy/search/categories', async (req, res) => {
  try {
    const data = await withLock(() =>
      navigateAndCapture(`${BASE_URL}/search`, '/api/backend/search/categories', 5000)
    );
    res.json(data);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Sugestões de busca
app.get('/proxy/search/suggestions', async (req, res) => {
  const { query = 'a', limit = 10 } = req.query;
  const searchUrl = `${BASE_URL}/search?search=${encodeURIComponent(query)}`;
  try {
    const data = await withLock(() =>
      navigateAndCapture(searchUrl, '/api/backend/search/suggestions', 5000)
    );
    res.json(data);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Livro por ID
app.get('/proxy/books/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const data = await withLock(() =>
      navigateAndCapture(`${BASE_URL}/livro/${id}`, `/api/backend/books/${id}`, 5000)
    );
    res.json(data);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Trending de busca
app.get('/proxy/search/trending', async (req, res) => {
  const { limit = 20 } = req.query;
  try {
    const data = await withLock(() =>
      navigateAndCapture(BASE_URL, '/api/backend/search/trending', 4000)
    );
    res.json(data);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// ── Start ──────────────────────────────────────────────────
async function start() {
  app.listen(PORT, () => {
    console.log(`\n🌐 Servidor em http://localhost:${PORT}\n`);
  });

  try {
    await initSession();
  } catch (e) {
    sessionStatus = 'error';
    sessionMessage = `Erro ao iniciar sessão: ${e.message}`;
    console.error('❌', sessionMessage);
  }
}

start();

process.on('SIGINT', async () => {
  console.log('\n🛑 Encerrando...');
  if (browser) await browser.close();
  process.exit(0);
});
