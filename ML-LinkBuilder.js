const { chromium } = require("playwright");
const axios = require("axios");
const path = require("path");
const fs = require("fs");

const SESSION_PATH = path.join(__dirname, "mercadolivre.json");
const LINKBUILDER_URL = "https://www.mercadolivre.com.br/afiliados/linkbuilder";
const CREATE_LINK_ENDPOINT =
    "https://www.mercadolivre.com.br/affiliate-program/api/v2/affiliates/createLink";

const USER_AGENT =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/**
 * Versão sem navegador persistente: o Playwright só é usado UMA VEZ,
 * pro login manual inicial. Depois disso a gente extrai os cookies da
 * sessão salva (storageState) e chama a API do Link Builder direto via
 * axios — sem abrir página nenhuma, sem "page.goto", sem timeout de rede
 * do navegador. Isso evita o crash de "Timeout 30000ms exceeded" que
 * acontecia toda vez que o WhatsApp reconectava e o código tentava
 * reabrir o Playwright + navegar até a página de novo.
 */
class MercadoLivreAffiliate {

    /**
     * @param {Object} opts
     * @param {string} opts.sessionPath - caminho do arquivo de sessão (storageState)
     */
    constructor(opts = {}) {
        this.sessionPath = opts.sessionPath || SESSION_PATH;
        this.cookieHeader = null;
    }

    temSessaoSalva() {
        return fs.existsSync(this.sessionPath);
    }

    /**
     * Garante que temos uma sessão salva. Se não tiver, abre o navegador
     * UMA vez pra login manual. Depois monta o header de cookies pra
     * usar com axios daqui pra frente — o navegador não fica mais aberto.
     */
    async iniciar() {
        if (!this.temSessaoSalva()) {
            await this._loginManual();
        }

        this._carregarCookiesDoArquivo();
    }

    async _loginManual() {
        console.log("\n>>> Nenhuma sessão salva encontrada para o Mercado Livre.");
        console.log(">>> Abrindo navegador para login manual (só acontece uma vez).\n");

        const browser = await chromium.launch({
            headless: false,
            args: ["--disable-blink-features=AutomationControlled"]
        });

        const context = await browser.newContext({
            userAgent: USER_AGENT,
            viewport: { width: 1366, height: 768 },
            locale: "pt-BR",
            timezoneId: "America/Sao_Paulo"
        });

        await context.addInitScript(() => {
            Object.defineProperty(navigator, "webdriver", { get: () => undefined });
        });

        const page = await context.newPage();
        await page.goto(LINKBUILDER_URL, { waitUntil: "domcontentloaded" });

        console.log(">>> Faça login manualmente na janela do navegador que abriu.");
        console.log(">>> Depois de logado e com o Link Builder carregado, volte aqui e pressione ENTER.\n");

        await this._aguardarEnter();

        await context.storageState({ path: this.sessionPath });
        await browser.close();

        console.log(`>>> Sessão salva em: ${this.sessionPath}`);
        console.log(">>> Nas próximas execuções o login será automático (sem abrir navegador).\n");
    }

    _aguardarEnter() {
        return new Promise((resolve) => {
            process.stdin.resume();
            process.stdin.once("data", () => {
                process.stdin.pause();
                resolve();
            });
        });
    }

    _carregarCookiesDoArquivo() {
        const storageState = JSON.parse(fs.readFileSync(this.sessionPath, "utf-8"));

        const cookiesRelevantes = (storageState.cookies || []).filter((c) =>
            c.domain.includes("mercadolivre.com.br")
        );

        if (cookiesRelevantes.length === 0) {
            throw new Error(
                "O arquivo de sessão (" + this.sessionPath + ") não tem cookies do Mercado Livre. " +
                "Apague o arquivo e rode de novo para logar manualmente."
            );
        }

        this.cookieHeader = cookiesRelevantes.map((c) => `${c.name}=${c.value}`).join("; ");
    }

    _recarregarCookiesSeNecessario() {
        // Caso o processo já esteja rodando há muito tempo e o arquivo tenha sido
        // atualizado (ex: você relogou manualmente), recarrega do disco.
        if (!this.cookieHeader) {
            this._carregarCookiesDoArquivo();
        }
    }

    async gerarLink(url, tag = "gruposrf") {
        this._recarregarCookiesSeNecessario();

        let resposta;
        try {
            resposta = await axios.post(
                CREATE_LINK_ENDPOINT,
                { urls: [url], tag },
                {
                    headers: {
                        "content-type": "application/json",
                        "cookie": this.cookieHeader,
                        "user-agent": USER_AGENT,
                        "referer": LINKBUILDER_URL,
                        "origin": "https://www.mercadolivre.com.br",
                        "accept": "application/json, text/plain, */*",
                        "accept-language": "pt-BR,pt;q=0.9,en;q=0.8"
                    },
                    timeout: 15000,
                    validateStatus: () => true
                }
            );
        } catch (erroRede) {
            throw new Error(
                "Falha de rede ao chamar a API do Mercado Livre para: " + url +
                "\nDetalhe: " + erroRede.message
            );
        }

        if (resposta.status === 401 || resposta.status === 403) {
            // Cookie pode ter expirado: recarrega do arquivo uma vez antes de desistir
            // (caso você tenha relogado manualmente e atualizado o storageState).
            this._carregarCookiesDoArquivo();
            throw new Error(
                "Sessão expirada ou inválida (status " + resposta.status + "). " +
                "Apague o arquivo " + this.sessionPath + " e rode de novo para logar manualmente."
            );
        }

        const dados = resposta.data;
        const item = dados?.urls?.[0];

        if (!item || !item.created) {
            throw new Error(
                "Não consegui gerar o link para: " + url + "\nResposta: " + JSON.stringify(dados)
            );
        }

        return {
            shortUrl: item.short_url,
            longUrl: item.long_url,
            originUrl: item.origin_url,
            raw: item
        };
    }

    async gerarLinks(urls, tag = "gruposrf") {
        const resultados = [];
        for (const url of urls) {
            try {
                const r = await this.gerarLink(url, tag);
                resultados.push({ url, ok: true, ...r });
            } catch (erro) {
                resultados.push({ url, ok: false, erro: erro.message });
            }
        }
        return resultados;
    }

    // Mantido só por compatibilidade com código antigo que chamava ml.fechar().
    // Não há mais navegador persistente pra fechar.
    async fechar() {}
}

module.exports = MercadoLivreAffiliate;