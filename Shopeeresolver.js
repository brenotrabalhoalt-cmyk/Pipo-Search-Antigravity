require("dotenv").config();
const axios = require("axios");
const crypto = require("crypto");

// ===== CREDENCIAIS SHOPEE =====
// Agora lidas do arquivo .env (veja .env.example). Nunca hardcode
// credenciais no código-fonte, principalmente se ele for pra algum
// repositório ou for compartilhado com alguém.
const SHOPEE_PARTNER_ID = process.env.SHOPEE_PARTNER_ID;
const SHOPEE_PARTNER_KEY = process.env.SHOPEE_PARTNER_KEY;

if (!SHOPEE_PARTNER_ID || !SHOPEE_PARTNER_KEY) {
    throw new Error(
        "SHOPEE_PARTNER_ID / SHOPEE_PARTNER_KEY não encontrados. " +
        "Crie um arquivo .env (baseado em .env.example) com essas variáveis preenchidas."
    );
}

const SHOPEE_API_URL = "https://open-api.affiliate.shopee.com.br/graphql";

// IMPORTANTE: o campo subIds no schema da Shopee é do tipo [String!] (lista de
// strings NÃO nulas). Declarar a variável como [String] (como estava antes)
// causa erro de validação do GraphQL ("used in position expecting type
// [String!]") mesmo que você nunca mande null de verdade — o erro é de tipo,
// não de conteúdo.
const MUTATION_SHORT_LINK = `
mutation($origin: String!, $subIds: [String!]) {
  generateShortLink(input: { originUrl: $origin, subIds: $subIds }) {
    shortLink
  }
}`;

function assinarPayload(payloadString) {
    const timestamp = Math.floor(Date.now() / 1000);
    const baseAssinatura = SHOPEE_PARTNER_ID + timestamp + payloadString + SHOPEE_PARTNER_KEY;
    const signature = crypto.createHash("sha256").update(baseAssinatura).digest("hex");
    return { timestamp, signature };
}

/**
 * Deixa uma string apta a ser usada como subId da Shopee:
 * - remove acentos
 * - remove tudo que não for letra ou número (espaços, símbolos, emojis, etc.)
 * - limita a 50 caracteres
 * - nunca retorna vazio/nulo (a Shopee exige [String!], sem nulos)
 */
function slugify(texto, maxLen = 50) {
    if (!texto || typeof texto !== "string") return "produto";

    const semAcento = texto.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const somenteAlfanumerico = semAcento.replace(/[^a-zA-Z0-9]+/g, "");
    const resultado = somenteAlfanumerico.slice(0, maxLen);

    return resultado || "produto";
}

/**
 * Gera o link de afiliado Shopee a partir de uma URL de produto (curta ou longa).
 * Não faz nenhum tipo de scraper: qualquer link válido da Shopee pode ser
 * convertido direto pela API de afiliados.
 *
 * @param {string} url - link do produto (ex: https://shopee.com.br/... ou https://s.shopee.com.br/...)
 * @param {string[]} subIds - até 5 sub-ids pra rastrear origem (serão sanitizados automaticamente)
 */
async function gerarLinkShopee(url, subIds = ["gruposrf"]) {
    // Sanitiza tudo antes de mandar pra API, mesmo que quem chamou já tenha
    // "esquecido" de tratar os valores.
    const subIdsSanitizados = (subIds || [])
        .filter(Boolean)
        .map((s) => slugify(String(s)));

    const variables = {
        origin: url,
        subIds: subIdsSanitizados.length ? subIdsSanitizados : ["gruposrf"]
    };
    const bodyObj = { query: MUTATION_SHORT_LINK, variables };
    const payloadString = JSON.stringify(bodyObj);

    const { timestamp, signature } = assinarPayload(payloadString);

    const resposta = await axios.post(SHOPEE_API_URL, payloadString, {
        headers: {
            "Content-Type": "application/json",
            "Authorization": `SHA256 Credential=${SHOPEE_PARTNER_ID}, Timestamp=${timestamp}, Signature=${signature}`
        },
        validateStatus: () => true // vamos tratar erro manualmente pra dar mensagem melhor
    });

    if (resposta.data?.errors?.length) {
        throw new Error(
            "Shopee API retornou erro: " + JSON.stringify(resposta.data.errors) +
            "\nURL enviada: " + url
        );
    }

    const shortLink = resposta.data?.data?.generateShortLink?.shortLink;

    if (!shortLink) {
        throw new Error(
            "Não consegui gerar o link de afiliado Shopee para: " + url +
            "\nResposta bruta: " + JSON.stringify(resposta.data)
        );
    }

    return shortLink;
}

module.exports = { gerarLinkShopee, slugify };