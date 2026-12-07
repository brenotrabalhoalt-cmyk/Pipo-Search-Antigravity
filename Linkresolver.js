const axios = require("axios");
const cheerio = require("cheerio");
const { URL } = require("url");

// Página normal de produto (mensagem de oferta única, tipo o Tênis Nike).
const SELETOR_BOTAO_PRODUTO =
    "a.poly-component__link.poly-component__link--action-link";

const HEADERS_PADRAO = {
    "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
    "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8"
};

async function _resolverComSeletor(urlCurta, seletor, headersExtras = {}) {
    const resposta = await axios.get(urlCurta, {
        headers: { ...HEADERS_PADRAO, ...headersExtras },
        maxRedirects: 5,
        validateStatus: (status) => status >= 200 && status < 400
    });

    const $ = cheerio.load(resposta.data);
    const href = $(seletor).attr("href");

    if (!href) {
        throw new Error(
            "Não encontrei o botão de ação (" +
                seletor +
                ") na página: " +
                urlCurta +
                "\nPossíveis causas: mudou a classe do botão, ou a página exige JS pra renderizar."
        );
    }

    return href;
}

/**
 * Resolve o link original do produto a partir do link curto (meli.la/...),
 * usando requisição HTTP direta + parsing de HTML (sem abrir navegador).
 * Usar para mensagens de OFERTA ÚNICA (produto normal).
 */
async function resolverLinkOriginal(urlCurta, headersExtras = {}) {
    return _resolverComSeletor(
        urlCurta,
        SELETOR_BOTAO_PRODUTO,
        headersExtras
    );
}

/**
 * Resolve o link da página de cupons usando a API interna do Mercado Livre.
 */
async function resolverLinkCupom(urlCurta, headersExtras = {}) {
    // Abre o link curto e segue os redirects
    const resposta = await axios.get(urlCurta, {
        headers: { ...HEADERS_PADRAO, ...headersExtras },
        maxRedirects: 5,
        validateStatus: (status) => status >= 200 && status < 400
    });

    const urlFinal = resposta.request.res.responseUrl;

    if (!urlFinal) {
        throw new Error("Não consegui descobrir a URL final da página.");
    }

    const pagina = new URL(urlFinal);

    // Monta a URL da API
    const api = new URL(
        "https://www.mercadolivre.com.br/api/home/recommendations/social/tabs"
    );

    // Copia todos os parâmetros da página
    pagina.searchParams.forEach((value, key) => {
        api.searchParams.set(key, value);
    });

    // Parâmetros adicionais
    api.searchParams.set("device", "desktop");
    api.searchParams.set("domain", "https://www.mercadolivre.com.br");
    api.searchParams.set("sub_path", pagina.pathname.replace("/social/", ""));
    api.searchParams.set("landingId", "social");
    api.searchParams.set("source", "affiliate-profile");

    const apiResp = await axios.get(api.toString(), {
        headers: {
            ...HEADERS_PADRAO,
            Accept: "application/json",
            Referer: urlFinal,
            ...headersExtras
        }
    });

    // Procura qualquer subtitle.url dentro do JSON
    function procurarUrl(obj) {
        if (!obj || typeof obj !== "object") return null;

        if (
            obj.subtitle &&
            typeof obj.subtitle.url === "string"
        ) {
            return obj.subtitle.url;
        }

        if (Array.isArray(obj)) {
            for (const item of obj) {
                const url = procurarUrl(item);
                if (url) return url;
            }
            return null;
        }

        for (const value of Object.values(obj)) {
            const url = procurarUrl(value);
            if (url) return url;
        }

        return null;
    }

    const href = procurarUrl(apiResp.data);

    if (!href) {
        throw new Error("Não encontrei subtitle.url na resposta da API.");
    }

    return href;
}

module.exports = {
    resolverLinkOriginal,
    resolverLinkCupom
};