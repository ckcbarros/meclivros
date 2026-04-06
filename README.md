# MEC Livros — API Explorer

Interface visual para explorar a API do [MEC Livros](https://meclivros.mec.gov.br), a plataforma de empréstimo de livros digitais do Ministério da Educação.

## Como funciona

O MEC Livros é protegido pelo **Cloudflare** com validação de TLS fingerprint (JA3/JA4), o que impede chamadas diretas à API via `curl`, `fetch` ou qualquer cliente HTTP convencional — mesmo com os cookies corretos.

A solução deste projeto usa o **Playwright** (browser real) como proxy:

1. Na inicialização, o servidor abre o Google Chrome em modo headless e carrega a homepage do MEC Livros, resolvendo o challenge do Cloudflare
2. A cada requisição do frontend, o servidor usa `page.reload()` para forçar o Next.js a re-buscar os dados — preservando o estado de sessão do CF
3. As respostas da API são interceptadas via `page.on('response')` e devolvidas ao browser do usuário como JSON
4. Requisições são processadas em fila (lock sequencial) já que a página Playwright é single-threaded

```
Browser do usuário → localhost:3456 → Playwright (Chrome) → meclivros.mec.gov.br
```

## Pré-requisitos

- **Node.js** v18 ou superior
- **Google Chrome** instalado em `/Applications/Google Chrome.app` (macOS)
- **macOS** (o caminho do executável do Chrome está fixo para Mac)

> No Linux/Windows, altere `chromePath` em `server.js` para o caminho correto do Chrome.

## Instalação

```bash
cd /Users/carlosbarros/dev/meclivros
npm install
```

Na primeira execução o Playwright baixa automaticamente suas dependências internas (já incluídas via `npm install`).

## Execução

```bash
npm start
```

O servidor inicializa em duas etapas:

```
🚀 Iniciando browser...
🌐 Servidor em http://localhost:3456
📡 Carregando sessão em meclivros.mec.gov.br...
✅ Sessão ativa — página carregada: "MEC Livros"
```

Aguarde a mensagem `✅ Sessão ativa` antes de usar a interface (leva cerca de 15–20 segundos).

Acesse **http://localhost:3456** no navegador.

Para encerrar: `Ctrl+C`

## Endpoints disponíveis

Todos os endpoints do proxy ficam em `http://localhost:3456/proxy/...`

### Status da sessão

```
GET /status
```

Retorna o estado atual da sessão Playwright.

```json
{
  "status": "ready",
  "message": "Sessão ativa — página carregada: \"MEC Livros\""
}
```

Possíveis valores de `status`: `initializing` | `ready` | `error`

---

### Recomendações em alta

```
GET /proxy/recommendations/trending
```

Lista os livros mais acessados e curtidos no momento, com dados de disponibilidade.

**Resposta:**
```json
{
  "books": [
    {
      "id": 1001450,
      "title": "Dostoiévski para Ocupados: Crime e Castigo",
      "authors": ["Fiodor Dostoiévski"],
      "cover_filename": "9786525057521.jpg",
      "epub_filename": "9786525057521.epub",
      "publisher": "Editora Appris",
      "published_date": "20260213",
      "page_count": 246,
      "categories": ["Literatura"],
      "language": "por",
      "likes_count": 1617,
      "availability": {
        "available": true,
        "copiesAvailable": 3381,
        "totalCopies": 5200,
        "waitlistCount": 0
      }
    }
  ]
}
```

---

### Seções da homepage

```
GET /proxy/home/sections
```

Retorna as seções exibidas na página inicial (banners e listas de livros em destaque).

**Resposta:**
```json
{
  "banners": [],
  "sections": [
    {
      "id": "destaques",
      "title": "Em Alta 🔥",
      "subtitle": "Os livros mais acessados agora",
      "books": [ ... ]
    }
  ]
}
```

---

### Coleções

```
GET /proxy/collections
```

Lista as coleções temáticas disponíveis na plataforma.

---

### Busca de livros

```
GET /proxy/books/search?query=historia&page=1&limit=20&category=Literatura
```

| Parâmetro  | Tipo   | Descrição                          | Exemplo         |
|------------|--------|------------------------------------|-----------------|
| `query`    | string | Termo de busca (título ou autor)   | `historia`      |
| `page`     | number | Número da página                   | `1`             |
| `limit`    | number | Itens por página                   | `20`            |
| `category` | string | Filtrar por categoria              | `Literatura`    |

> **Atenção:** Este endpoint depende da página de busca do MEC Livros (`/search`), que pode ser bloqueada pelo Cloudflare em algumas situações.

---

### Livro por ID

```
GET /proxy/books/:id
```

Retorna os detalhes completos de um livro, incluindo descrição, avaliações e disponibilidade.

**Exemplo:**
```
GET /proxy/books/1001450
```

---

### Categorias

```
GET /proxy/search/categories?includeBookCount=true
```

Lista todas as categorias disponíveis, opcionalmente com contagem de livros.

---

### Tendências de busca

```
GET /proxy/search/trending?limit=20
```

Retorna os termos e livros mais buscados no momento.

---

### Sugestões de busca

```
GET /proxy/search/suggestions?query=hist&limit=10
```

Retorna sugestões de autocomplete para um termo de busca.

---

## Estrutura do projeto

```
meclivros/
├── server.js          # Servidor Express + proxy Playwright
├── package.json       # Dependências (express, playwright)
├── README.md
└── public/
    └── index.html     # Interface visual (HTML/CSS/JS inline)
```

## Arquitetura técnica

### Por que Playwright e não curl/fetch?

O Cloudflare usa **TLS fingerprinting (JA3/JA4)**: valida não apenas cookies, mas a assinatura criptográfica da conexão TLS. Qualquer biblioteca HTTP (curl, axios, httpx, node-fetch) tem uma assinatura diferente de um browser real e recebe 403 — mesmo com `cf_clearance` cookie presente.

O Playwright usa o Google Chrome real, com o perfil TLS correto.

### Por que page.reload() e não page.goto()?

Navegar para `about:blank` e de volta limpa o estado JavaScript do Cloudflare (armazenado em memória/localStorage), fazendo o CF re-desafiar na volta. `page.reload()` mantém o contexto de sessão intacto e as requisições à API passam como 200.

### Por que desativar o cache via CDP?

```javascript
const cdp = await context.newCDPSession(page);
await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
```

Sem isso, o browser serve recursos do cache do disco (HTTP 304) e o Next.js não re-dispara as chamadas à API. Com o cache desativado, cada reload força requisições de rede reais.

### Lock sequencial

O Playwright opera sobre uma única instância de página. Múltiplas requisições simultâneas ao servidor causariam condições de corrida (navegações conflitantes). A fila de Promises garante execução sequencial:

```javascript
let queue = Promise.resolve();
function withLock(fn) {
  const next = queue.then(() => fn());
  queue = next.catch(() => {});
  return next;
}
```

## Campos retornados por livro

| Campo              | Tipo    | Descrição                                    |
|--------------------|---------|----------------------------------------------|
| `id`               | number  | ID único do livro                            |
| `title`            | string  | Título                                       |
| `authors`          | array   | Lista de autores                             |
| `description`      | string  | Sinopse                                      |
| `publisher`        | string  | Editora                                      |
| `published_date`   | string  | Data de publicação (formato `YYYYMMDD`)      |
| `page_count`       | number  | Número de páginas                            |
| `categories`       | array   | Categorias (Literatura, Juvenil, etc.)       |
| `language`         | string  | Código de idioma (`por`, `eng`, etc.)        |
| `likes_count`      | number  | Número de curtidas                           |
| `cover_filename`   | string  | Nome do arquivo de capa (`.jpg`)             |
| `epub_filename`    | string  | Nome do arquivo EPUB                         |
| `isbn`             | string  | ISBN (quando disponível)                     |
| `access_type`      | string  | Tipo de acesso (`ppu`, `26_loans`)           |
| `availability`     | object  | Disponibilidade com cópias e fila de espera  |

## Limitações conhecidas

- **Endpoints de busca** (`/books/search`, `/search/categories`, `/search/suggestions`) dependem da página `/search` do MEC Livros, que tem proteção CF mais restrita e pode retornar timeout em alguns momentos
- **Requisições sequenciais**: por usar uma única página Playwright, as requisições são enfileiradas — não há paralelismo. Cada chamada leva ~5–8 segundos
- **macOS apenas**: o caminho do Chrome está hardcoded para Mac. Ajuste `chromePath` em `server.js` para outros sistemas
- O servidor precisa de conexão com a internet ativa para funcionar

## Dependências

| Pacote       | Versão   | Uso                                        |
|--------------|----------|--------------------------------------------|
| `express`    | ^4.18.2  | Servidor HTTP local                        |
| `playwright` | ^1.44.0  | Browser automation (Google Chrome headless)|
