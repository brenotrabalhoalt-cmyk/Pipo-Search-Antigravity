# Buscador de Promoções com Conversão para Afiliados

Aplicação web (backend Node.js + TypeScript e frontend funcional) que recebe o nome de um produto ou um link da **Shopee** ou **Mercado Livre** e retorna até 10 ofertas com links de afiliado convertidos automaticamente.

## Estrutura do projeto

```text
backend/
  src/
    config.ts
    server.ts
    routes/search.ts
    core/
      cache.ts
      concurrency.ts
      logger.ts
      merge.ts
      normalize.ts
      pipeline.ts
      rateLimit.ts
      router.ts
      types.ts
    platforms/
      shopee/{client,resolver,search,affiliate}.ts
      mercadolivre/{session,resolver,search,affiliate}.ts
  secrets/
    mercadolivre.json        # NÃO versionar; NÃO servir estaticamente
  tests/
  .env.example
  .gitignore
frontend/
  index.html
  styles.css
  app.js
```

## Configuração

1. Copie `backend/.env.example` para `backend/.env` e preencha suas credenciais:

```env
SHOPEE_PARTNER_ID=seu_partner_id
SHOPEE_PARTNER_KEY=sua_partner_key
ML_AFFILIATE_TAG=gruposrf
ML_SESSION_FILE=./secrets/mercadolivre.json
PORT=3000
CACHE_TTL_SECONDS=300
RATE_LIMIT_PER_MINUTE=20
```

| Variável | Obrigatória | Descrição |
| --- | --- | --- |
| `SHOPEE_PARTNER_ID` | Sim | ID de parceiro da Shopee Affiliate Open API. O servidor falha ao iniciar se estiver ausente. |
| `SHOPEE_PARTNER_KEY` | Sim | Chave secreta da Shopee para assinatura SHA-256. O servidor falha ao iniciar se estiver ausente. |
| `ML_AFFILIATE_TAG` | Não | Tag de afiliado do Mercado Livre enviada ao `createLink` (padrão: `gruposrf`). |
| `ML_SESSION_FILE` | Não | Caminho do arquivo `storageState` do Mercado Livre (padrão: `./secrets/mercadolivre.json`). Se ausente ou inválido, o servidor sobe normalmente com a conversão do ML desativada e emite warning. |
| `ML_SESSION_JSON` | Não | Alternativa ao arquivo em disco (ideal para Serverless/Vercel): conteúdo JSON completo do `mercadolivre.json`. |
| `ML_COOKIE_HEADER` | Não | Alternativa mais enxuta para Serverless: string pronta do header `Cookie` para `mercadolivre.com.br` (tem prioridade sobre `ML_SESSION_JSON` e `ML_SESSION_FILE`). |
| `PORT` | Não | Porta HTTP do servidor local (padrão: `3000`). |
| `CACHE_TTL_SECONDS` | Não | TTL do cache em memória em segundos (padrão: `300`). Resultados degradados (`affiliate: false`) usam TTL curto de no máximo `10s`. |
| `RATE_LIMIT_PER_MINUTE` | Não | Limite de requisições por minuto por IP em `POST /api/search` (padrão: `20`). |
| `HTTP_TIMEOUT_MS` | Não | Timeout das chamadas HTTP externas em milissegundos (padrão: `12000` local; `7500` na Vercel). |

2. **Sessão do Mercado Livre (`mercadolivre.json`)**:
   - Coloque o arquivo `mercadolivre.json` (formato `storageState` gerado pelo Playwright: `{ cookies: [...], origins: [...] }`) em `backend/secrets/mercadolivre.json`.
   - O backend lê apenas os cookies cujo `domain` contém `mercadolivre.com.br` e descarta cookies vencidos (`expires > 0 && expires < agora`), mantendo cookies de sessão (`expires = -1`).
   - Se você substituir o arquivo `backend/secrets/mercadolivre.json` por uma sessão nova, o servidor detecta a alteração pelo `mtime` (ou ao receber 401/403) e recarrega sem precisar reiniciar.
   - Este arquivo está no `.gitignore` e nunca é servido estaticamente nem incluído em logs/respostas.

## Como rodar localmente

```bash
cd backend
npm install
npm run build
npm start
```

Em desenvolvimento (hot reload):

```bash
cd backend
npm run dev
```

Acesse `http://localhost:3000` no navegador.

Para rodar os testes automatizados e checagem de tipos:

```bash
cd backend
npm run typecheck
npm test
```

## Deploy Serverless na nuvem (Vercel, sem PC ligado)

O projeto também inclui funções Serverless Node.js na raiz ([`api/search.ts`](api/search.ts) e [`api/health.ts`](api/health.ts)), além de [`vercel.json`](vercel.json), [`package.json`](package.json) e [`.vercelignore`](.vercelignore):

1. Suba o repositório para o GitHub (os arquivos `.env`, `secrets/` e `mercadolivre.json` já estão bloqueados pelo `.gitignore` e `.vercelignore`).
2. Importe o projeto na **Vercel** mantendo o diretório raiz (`.`).
3. Nas **Environment Variables** da Vercel, cadastre:
   - `SHOPEE_PARTNER_ID`
   - `SHOPEE_PARTNER_KEY`
   - `ML_AFFILIATE_TAG` (ex.: `gruposrf`)
   - `ML_SESSION_JSON` (cole o conteúdo do `mercadolivre.json`) **ou** `ML_COOKIE_HEADER` (apenas os cookies de `mercadolivre.com.br` no formato `nome=valor; ...`).
4. Faça o deploy (com **Root Directory** vazio na raiz `.`). O [`vercel.json`](vercel.json) aponta `outputDirectory` diretamente para `frontend/` (servido pela CDN da Vercel), enquanto `/api/search` e `/api/health` rodam no runtime Node.js da Vercel (com timeout externo padrão reduzido para `7500ms` quando `VERCEL=1`).

> **Observações do modo Serverless**: cache e rate limit em memória valem por instância aquecida (podendo zerar em cold starts), e o Mercado Livre pode exigir renovação periódica de `ML_SESSION_JSON`/`ML_COOKIE_HEADER` ou bloquear buscas por texto a partir de IPs de datacenter.

## Estratégia de busca por texto no Mercado Livre (descobertas empíricas)

A busca de candidatos do ML está isolada em `fetchMLCandidates` ([`backend/src/platforms/mercadolivre/search.ts`](backend/src/platforms/mercadolivre/search.ts)) com fallback em cadeia:

1. **Estratégia 1 — API pública (`https://api.mercadolibre.com/sites/MLB/search?q={term}&limit=40`)**:
   - **Resultado nos testes reais**: retornou `HTTP 403` (`{"message":"forbidden","error":"forbidden"}`) sem token OAuth.
   - **Campos mapeados quando disponível**: `id`, `title`, `price`, `original_price`, `permalink`, `thumbnail`, `sold_quantity`, `reviews.rating_average`.
2. **Estratégia 2 — Página de listagem (`https://lista.mercadolivre.com.br/{slug}`) com Cheerio**:
   - **Resultado nos testes reais**: sem cookies redirecionou para `/gz/account-verification`; com os cookies de sessão redirecionou para `/captcha/wall/web-risk-verification/logged`.
   - **Campos mapeados quando disponível**: `id` (`MLB...` extraído da URL), `title`, `price`, `originalPrice`, `url`, `image`, `rating`, `sales` (via seletores DOM ou `script#__PRELOADED_STATE__`).
3. **Estratégia 3 — Degradação graciosa**:
   - Quando as duas estratégias anteriores falham ou exigem verificação anti-bot, `fetchMLCandidates` retorna lista vazia + `warning` explicativo. No modo `platform: "auto"`, o backend devolve os resultados da Shopee normalmente acompanhados do `warning`.

### Validações reais vs. mockadas

- **Validado com chamadas reais à rede**:
  - Leitura e filtragem de cookies de `backend/secrets/mercadolivre.json` e chamada `POST /affiliate-program/api/v2/affiliates/createLink` (retornou `HTTP 200` com validação real da sessão pelo Mercado Livre).
  - Chamada real a `https://api.mercadolibre.com/sites/MLB/search` (confirmado `HTTP 403`) e `https://lista.mercadolivre.com.br/tenis-nike` (confirmado redirecionamento para verificação anti-bot/account-verification).
- **Validado com testes automatizados (mocks HTTP)**:
  - Fluxo completo da Shopee (`Shopeeresolver` / assinatura SHA-256, variáveis GraphQL, `Int64` para `itemId`/`shopId`, sanitização de `subIds`, resolução de até 5 redirects com proteção SSRF, busca paralela e fallback por item) — **não foi possível testar a API real da Shopee porque `SHOPEE_PARTNER_ID` e `SHOPEE_PARTNER_KEY` não estão configurados neste ambiente**.
  - Resolução de links `meli.la`, páginas `/social/` via `social/tabs`, limpeza de parâmetros de tracking, `createLink` em lote, fallback de sessão 401/403 e ausência de `mercadolivre.json`.
  - Pipeline completo (normalização, tiers, remoção de variações duplicadas, garantias de menor preço e mais vendido, amostragem ponderada, `isCheapest`, mescla `auto`, cache, rate limit e validação de domínios).

## Pontos frágeis e constantes editáveis

- **Botão de ação em links curtos `meli.la` (`ML_ACTION_LINK_SELECTORS`)**: [`backend/src/platforms/mercadolivre/resolver.ts`](backend/src/platforms/mercadolivre/resolver.ts) — lista ordenada de seletores CSS (iniciando por `a.poly-component__link.poly-component__link--action-link`).
- **Parâmetros de tracking removidos do ML (`ML_TRACKING_QUERY_PARAMS`)**: [`backend/src/platforms/mercadolivre/resolver.ts`](backend/src/platforms/mercadolivre/resolver.ts) — preserva `wid`, `sku`, `pdp_filters`, `item_id`.
- **Seletores de cards da listagem ML (`ML_LISTA_SELECTORS`)**: [`backend/src/platforms/mercadolivre/search.ts`](backend/src/platforms/mercadolivre/search.ts) — seletores dos cards `.poly-card` / `.ui-search-layout__item`.
- **Schema `productOfferV2` da Shopee**: [`backend/src/platforms/shopee/search.ts`](backend/src/platforms/shopee/search.ts) — usa os campos reais da API brasileira (`priceMin`, `priceMax`, `priceDiscountRate`; `price` e `historicalPrice` não existem no schema de `ProductOfferV2` da Shopee BR) e variáveis GraphQL (`Int64` com fallback automático para `Int`, sem interpolação).
- **Pesos e cotas do pipeline**:
  - `TIER_MULTIPLIER`, `RESULT_COUNT`, `VARIATION_PREFIX_LENGTH` em [`backend/src/core/pipeline.ts`](backend/src/core/pipeline.ts).
  - `PLATFORM_MIN_QUOTA` em [`backend/src/core/merge.ts`](backend/src/core/merge.ts).
