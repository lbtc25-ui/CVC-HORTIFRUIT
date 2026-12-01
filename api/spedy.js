// Vercel Function — proxy autenticado para a API do Spedy.
//
// Mesmo motivo do api/omie.js: o app é uma SPA (Vite), então a chave de API
// do Spedy não pode viver em código que vai pro navegador — quem abrisse o
// DevTools teria acesso de emissão de NF-e da conta inteira. Por isso a
// chamada passa por aqui: a chave fica só em variável de ambiente do
// servidor (Vercel → Settings → Environment Variables → SPEDY_API_KEY e
// SPEDY_BASE_URL, sem prefixo VITE_).
//
// Diferente do Omie (uma API "RPC" só, com módulo/recurso/call), o Spedy é
// uma API REST de verdade — path + método HTTP + corpo JSON — então o
// proxy é um repasse mais direto.
//
// Duas formas de chamar:
//   - POST { path, method, body? } — pra chamadas via fetch/JS (criar nota,
//     consultar status). A resposta do Spedy é JSON.
//   - GET ?path=/product-invoices/{id}/pdf — pensado pra virar o `href` de
//     um link clicável (abrir o DANFE numa aba nova sem passar por JS). A
//     resposta do Spedy aqui é o arquivo binário (PDF/XML), não JSON.
//
// SPEDY_BASE_URL troca entre sandbox (https://sandbox-api.spedy.com.br/v1)
// e produção (https://api.spedy.com.br/v1) — mesma lógica de trocar
// OMIE_APP_KEY/SECRET quando for a hora de ir pra produção de verdade.

// PUT: um dos endereços testados para a carta de correção (src/lib/spedy.js).
// Versão mínima das regras da nota que o app precisa mandar para emitir
// NF-e (VERSAO_NFE em src/lib/spedy.js). 3 = código do cadastro (PRD…) e
// saco com fruta e peso na descrição; 4 = IBS/CBS nos itens (Reforma
// Tributária).
const VERSAO_NFE_MINIMA = 4;

// Emissão de NF-e desligada no sistema da CVC (EMISSAO_NFE_DESABILITADA em
// src/lib/spedy.js). A trava fica aqui também para valer em aparelho com a
// versão antiga do app aberta. Consultas, cancelamento e CC-e continuam.
const EMISSAO_NFE_DESABILITADA = true;

const METODOS_PERMITIDOS = new Set(["GET", "POST", "PUT", "DELETE"]);
// Só os recursos que o app realmente usa — não é um proxy genérico pra
// conta inteira do Spedy. "/orders" é o registro da venda no painel da
// Spedy (a nota em si continua saindo por "/product-invoices"). As notas
// recebidas não passam pela Spedy: vêm direto da SEFAZ, pelo api/sefaz.js.
const PREFIXOS_PERMITIDOS = ["/product-invoices", "/orders"];
// ".." ficaria de fora do prefixo depois que a URL fosse normalizada
// ("/orders/../companies" vira "/companies").
const caminhoPermitido = (path) =>
  !path.includes("..") &&
  PREFIXOS_PERMITIDOS.some((p) => path === p || path.startsWith(`${p}/`) || path.startsWith(`${p}?`));

export default async function handler(req, res) {
  const baseUrl = process.env.SPEDY_BASE_URL;
  const apiKey = process.env.SPEDY_API_KEY;

  let path, method, body, versaoNfe;
  if (req.method === "GET") {
    path = req.query?.path;
    method = "GET";
  } else if (req.method === "POST") {
    ({ path, method = "POST", body, versaoNfe } = req.body ?? {});
  } else {
    res.status(405).json({ erro: "Método não permitido" });
    return;
  }

  if (!baseUrl || !apiKey) {
    res.status(500).json({ erro: "SPEDY_BASE_URL e SPEDY_API_KEY não estão configurados no servidor" });
    return;
  }

  if (!path || !method) {
    res.status(400).json({ erro: "Informe path (POST também precisa de method)" });
    return;
  }
  if (!METODOS_PERMITIDOS.has(method)) {
    res.status(400).json({ erro: `Método "${method}" não está na lista permitida deste proxy` });
    return;
  }
  if (!caminhoPermitido(path)) {
    res.status(400).json({ erro: `Caminho "${path}" não está na lista permitida deste proxy` });
    return;
  }

  // Trava no servidor para a emissão de NF-e: aparelho com a versão antiga
  // do app aberta (a atualização só entra quando a pessoa aceita o aviso)
  // mandava o id interno do produto como código (a NF 43 saiu com UUID) ou
  // o saco só como "Saco 10 kg". Recusa versão velha e, por garantia, item
  // com código vazio/UUID ou saco sem a fruta na descrição.
  if (method === "POST" && path.split("?")[0] === "/product-invoices") {
    if (EMISSAO_NFE_DESABILITADA) {
      res.status(403).json({ erro: "A emissão de NF-e pelo sistema da CVC está desabilitada." });
      return;
    }
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const SACO_GENERICO = /^saco\s*(de\s*)?[\d.,]+\s*kg$/i;
    const itens = Array.isArray(body?.items) ? body.items : [];
    if (!(Number(versaoNfe) >= VERSAO_NFE_MINIMA)) {
      res.status(400).json({
        erro: "Este aparelho está com uma versão antiga do app. Toque em Atualizar no aviso (ou feche e abra o app) e emita a nota de novo.",
      });
      return;
    }
    const ruim = itens.find((i) => !String(i?.code ?? "").trim() || UUID.test(String(i.code))
      || /[^0-9A-Za-z]/.test(String(i.code)) || SACO_GENERICO.test(String(i?.description ?? "").trim()));
    if (ruim) {
      res.status(400).json({
        erro: `Item com código ou descrição fora do padrão ("${ruim.code ?? ""}" — "${ruim.description ?? ""}"). ` +
          "Confira o cadastro do produto (código só com letras e números; saco com a fruta) e emita de novo.",
      });
      return;
    }
  }

  try {
    const resposta = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "X-Api-Key": apiKey,
        ...(method === "GET" ? {} : { "Content-Type": "application/json" }),
      },
      body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    });

    const contentType = resposta.headers.get("content-type") || "";
    if (contentType.includes("json")) {
      const dados = await resposta.json().catch(() => null);
      res.status(resposta.status).json(dados);
    } else {
      // PDF/XML do DANFE — repassa o arquivo binário como veio, sem tentar
      // interpretar como JSON.
      const buffer = Buffer.from(await resposta.arrayBuffer());
      res.status(resposta.status);
      res.setHeader("Content-Type", contentType || "application/octet-stream");
      res.send(buffer);
    }
  } catch (erro) {
    res.status(502).json({ erro: "Falha ao comunicar com o Spedy", detalhe: String(erro) });
  }
}
