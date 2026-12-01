import { useEffect, useMemo, useState } from "react";

import { Btn, Card, FiltroPills, Icon, Input, Modal, Select, StatCard, TabelaRolavel } from "../components/ui";
import { conciliar, diasEntre, lancamentosDoSistema, mesInteiro, nomesPorDocumento } from "../lib/conciliacao";
import { formatarData, hojeISO, vencimentoDe } from "../lib/datas";
import { lerArquivoExtrato } from "../lib/extratoArquivo";
import { exportarPdf, exportarXlsx } from "../lib/exportar";
import { novoId } from "../lib/mappers";
import { vencimentoDoPedido } from "../lib/notaSemanal";
import { COLORS, brl } from "../lib/tema";

/**
 * Conciliação bancária — o extrato do mês contra o que está lançado no app.
 *
 * Envia o extrato (OFX, CSV, Excel ou PDF), escolhe o período e o app casa
 * cada movimento pelo CNPJ/CPF e nome de quem pagou ou recebeu, pelo valor e
 * pela data (regras em src/lib/conciliacao.js). O que não bate aparece para
 * resolver: confirmar, vincular à mão, lançar a despesa que faltou, ignorar
 * (tarifa, transferência entre contas) ou dar baixa no que foi recebido/pago.
 *
 * Não tem tabela própria: o extrato e as decisões tomadas à mão ficam
 * guardados neste aparelho (localStorage). O que muda os dados de verdade —
 * baixa em venda e boleto, despesa nova — vai pela sincronização de sempre.
 */

const CHAVE = "cc.conciliacao.v1";

function lerGuardado() {
  try {
    const bruto = localStorage.getItem(CHAVE);
    return bruto ? JSON.parse(bruto) : null;
  } catch {
    return null;
  }
}

function guardar(estado) {
  try {
    localStorage.setItem(CHAVE, JSON.stringify(estado));
  } catch {
    // Sem armazenamento (aba anônima): funciona, só não lembra depois.
  }
}

const TONS = {
  ok: { bg: COLORS.verdePale, cor: COLORS.verde },
  atencao: { bg: "#FFF3CD", cor: "#856404" },
  ruim: { bg: "#FFEBEE", cor: COLORS.vermelho },
  info: { bg: "#E3EEF5", cor: COLORS.azul },
  neutro: { bg: COLORS.cinzaClaro, cor: COLORS.cinzaEscuro },
};

const Selo = ({ tom, children, title }) => (
  <span title={title} style={{ background: TONS[tom].bg, color: TONS[tom].cor, padding: "2px 10px", borderRadius: 20, fontSize: 12, fontWeight: 600, whiteSpace: "nowrap" }}>
    {children}
  </span>
);

const STATUS = {
  conciliado: { tom: "ok", rotulo: "Conciliado" },
  provavel: { tom: "info", rotulo: "Provável" },
  divergente: { tom: "atencao", rotulo: "Divergente" },
  sem_lancamento: { tom: "ruim", rotulo: "Sem lançamento" },
  ignorado: { tom: "neutro", rotulo: "Ignorado" },
};

const TIPO = { venda: "Venda", boleto: "Pagamento programado", despesa: "Despesa", folha: "Folha", compra: "Compra de fruta", combustivel: "Combustível" };

const MOTIVOS_IGNORAR = ["Tarifa bancária", "Transferência entre contas", "Aplicação / resgate", "Empréstimo", "Retirada dos sócios", "Outro"];

const th = { textAlign: "left", fontSize: 12, color: COLORS.cinza, padding: "10px 12px", fontWeight: 600, textTransform: "uppercase", letterSpacing: 0.5, whiteSpace: "nowrap" };
const td = { padding: "10px 12px", fontSize: 13, verticalAlign: "top" };
const linkBtn = (cor = COLORS.verde) => ({
  background: "none", border: `1px solid ${cor}`, color: cor, borderRadius: 6, padding: "4px 10px",
  fontSize: 12, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap",
});
const valorCor = (v) => (v < 0 ? COLORS.vermelho : COLORS.verde);
const mascaraDoc = (d) => (d.length === 14
  ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5")
  : d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4"));

/** Mês anterior ao de uma data ISO. */
const mesAnterior = (iso) => mesInteiro(vencimentoDe(`${iso.slice(0, 7)}-01`, -1));

// ─── Vincular à mão ─────────────────────────────────────────────────────────

function Vincular({ item, lancamentos, usados, aoConfirmar, aoFechar }) {
  const mov = item.movimento;
  const [busca, setBusca] = useState("");
  const [marcados, setMarcados] = useState(() => new Set(item.lancamentos.map((l) => l.chave)));
  const alvo = Math.abs(mov.valor);
  const opcoes = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    return lancamentos
      .filter((l) => l.sentido === Math.sign(mov.valor) && diasEntre(l.data, mov.data) <= 60)
      .filter((l) => !usados.has(l.chave) || marcados.has(l.chave))
      .filter((l) => !termo || l.descricao.toLowerCase().includes(termo) || String(l.valores[0]).includes(termo.replace(",", ".")))
      .sort((a, b) => Math.abs(a.valores[0] - alvo) - Math.abs(b.valores[0] - alvo) || diasEntre(a.data, mov.data) - diasEntre(b.data, mov.data))
      .slice(0, 80);
  }, [lancamentos, usados, marcados, busca, mov, alvo]);
  const soma = lancamentos.filter((l) => marcados.has(l.chave)).reduce((s, l) => s + l.valores[0], 0);
  const dif = Math.round((alvo - soma) * 100) / 100;
  const alternar = (c) => setMarcados((m) => {
    const n = new Set(m);
    if (n.has(c)) n.delete(c); else n.add(c);
    return n;
  });

  return (
    <Modal title="Vincular ao lançamento" onClose={aoFechar}>
      <div style={{ fontSize: 13, marginBottom: 12, lineHeight: 1.5 }}>
        <strong>{formatarData(mov.data)}</strong> · {mov.descricao}<br />
        <strong style={{ color: valorCor(mov.valor) }}>{brl(mov.valor)}</strong>
      </div>
      <Input placeholder="Buscar cliente, fornecedor, descrição ou valor" value={busca} onChange={(e) => setBusca(e.target.value)} />
      <div style={{ margin: "12px 0", maxHeight: 340, overflowY: "auto", border: `1px solid ${COLORS.cinzaClaro}`, borderRadius: 8 }}>
        {opcoes.length === 0 && <div style={{ padding: 14, fontSize: 13, color: COLORS.cinza }}>Nada lançado com esse sentido perto dessa data.</div>}
        {opcoes.map((l) => (
          <label key={l.chave} style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "9px 12px", borderBottom: `1px solid ${COLORS.cinzaClaro}`, cursor: "pointer", fontSize: 13 }}>
            <input type="checkbox" checked={marcados.has(l.chave)} onChange={() => alternar(l.chave)} style={{ marginTop: 3 }} />
            <span style={{ flex: 1, minWidth: 0 }}>
              <span style={{ fontWeight: 600 }}>{l.descricao}</span><br />
              <span style={{ color: COLORS.cinza, fontSize: 12 }}>{TIPO[l.tipo]} · {formatarData(l.data)} · {l.situacao}</span>
            </span>
            <strong style={{ whiteSpace: "nowrap" }}>{brl(l.valores[0])}</strong>
          </label>
        ))}
      </div>
      <div style={{ fontSize: 13, marginBottom: 14 }}>
        Marcado: <strong>{brl(soma)}</strong>
        {marcados.size > 0 && (dif === 0
          ? <span style={{ color: COLORS.verde, fontWeight: 600 }}> · bate com o extrato</span>
          : <span style={{ color: "#856404", fontWeight: 600 }}> · diferença de {brl(dif)}</span>)}
      </div>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
        <Btn variant="secondary" onClick={aoFechar}>Cancelar</Btn>
        <Btn icon="check" disabled={!marcados.size} onClick={() => aoConfirmar([...marcados])}>Vincular</Btn>
      </div>
    </Modal>
  );
}

// ─── Lançar a despesa que faltou ────────────────────────────────────────────

function LancarDespesa({ item, categorias, aoConfirmar, aoFechar }) {
  const mov = item.movimento;
  const [categoria, setCategoria] = useState(/TARIFA|IOF|JUROS/i.test(mov.descricao) ? "Outros" : categorias[0]);
  const [descricao, setDescricao] = useState(mov.descricao.slice(0, 120));
  const [data, setData] = useState(mov.data);
  return (
    <Modal title="Lançar em Despesas" onClose={aoFechar}>
      <p style={{ fontSize: 13, color: COLORS.cinzaEscuro, marginTop: 0 }}>
        Saída de <strong>{brl(Math.abs(mov.valor))}</strong> que não está no app. Ela entra em Despesas (e no resultado) e já fica conciliada.
      </p>
      <div style={{ display: "grid", gap: 12 }}>
        <Select label="Categoria" value={categoria} onChange={(e) => setCategoria(e.target.value)} options={categorias.map((c) => ({ value: c, label: c }))} />
        <Input label="Descrição" value={descricao} onChange={(e) => setDescricao(e.target.value)} />
        <Input label="Data" type="date" value={data} onChange={(e) => setData(e.target.value)} />
      </div>
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 18, flexWrap: "wrap" }}>
        <Btn variant="secondary" onClick={aoFechar}>Cancelar</Btn>
        <Btn icon="plus" disabled={!data || !descricao.trim()} onClick={() => aoConfirmar({ categoria, descricao: descricao.trim(), data })}>Lançar despesa</Btn>
      </div>
    </Modal>
  );
}

function Ignorar({ item, aoConfirmar, aoFechar }) {
  const [motivo, setMotivo] = useState(/TARIFA|CESTA|PACOTE/i.test(item.movimento.descricao) ? "Tarifa bancária" : MOTIVOS_IGNORAR[1]);
  return (
    <Modal title="Ignorar este movimento" onClose={aoFechar}>
      <p style={{ fontSize: 13, marginTop: 0 }}>{formatarData(item.movimento.data)} · {item.movimento.descricao} · <strong>{brl(item.movimento.valor)}</strong></p>
      <Select label="Por quê?" value={motivo} onChange={(e) => setMotivo(e.target.value)} options={MOTIVOS_IGNORAR.map((m) => ({ value: m, label: m }))} />
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 18 }}>
        <Btn variant="secondary" onClick={aoFechar}>Cancelar</Btn>
        <Btn onClick={() => aoConfirmar(motivo)}>Ignorar</Btn>
      </div>
    </Modal>
  );
}

// ─── Tela ───────────────────────────────────────────────────────────────────

export default function ConciliacaoBancaria({ dados, setDados, categorias }) {
  const [inicial] = useState(lerGuardado);
  const [arquivos, setArquivos] = useState(inicial?.arquivos ?? []);
  const [movimentos, setMovimentos] = useState(inicial?.movimentos ?? []);
  const [vinculos, setVinculos] = useState(inicial?.vinculos ?? {});
  const [de, setDe] = useState(inicial?.de ?? mesAnterior(hojeISO()).de);
  const [ate, setAte] = useState(inicial?.ate ?? mesAnterior(hojeISO()).ate);
  const [filtro, setFiltro] = useState("pendencias");
  const [sentido, setSentido] = useState("todos");
  const [lendo, setLendo] = useState(false);
  const [erro, setErro] = useState("");
  const [aviso, setAviso] = useState("");
  const [modal, setModal] = useState(null);

  useEffect(() => { guardar({ arquivos, movimentos, vinculos, de, ate }); }, [arquivos, movimentos, vinculos, de, ate]);

  const lancamentos = useMemo(
    () => lancamentosDoSistema(dados, { vencimentoDaVenda: (d, v) => vencimentoDoPedido(d, v) }),
    [dados],
  );
  const nomesDoDoc = useMemo(() => nomesPorDocumento(dados), [dados]);
  const resultado = useMemo(
    () => conciliar(movimentos, lancamentos, { de, ate, vinculos, nomesDoDoc }),
    [movimentos, lancamentos, de, ate, vinculos, nomesDoDoc],
  );
  const usados = useMemo(() => new Set(resultado.itens.flatMap((i) => i.lancamentos.map((l) => l.chave))), [resultado]);

  const extremos = movimentos.length
    ? { de: movimentos[0].data, ate: movimentos[movimentos.length - 1].data }
    : null;

  const aoEscolher = async (lista) => {
    if (!lista.length) return;
    setLendo(true);
    setErro("");
    setAviso("");
    try {
      const ano = Number((de || hojeISO()).slice(0, 4));
      let novos = [];
      const lidos = [];
      for (const arq of lista) {
        const { movimentos: m, formato } = await lerArquivoExtrato(arq, ano);
        lidos.push({ nome: arq.name, formato, n: m.length });
        novos = novos.concat(m);
      }
      if (!novos.length) {
        setErro("Não achei movimentos no arquivo. O melhor formato é o OFX (no internet banking: Extrato → Exportar → OFX / Money). CSV e Excel também servem; PDF depende do banco.");
        return;
      }
      const ids = new Set(movimentos.map((m) => m.id));
      const juntos = [...movimentos, ...novos.filter((m) => !ids.has(m.id))].sort((a, b) => a.data.localeCompare(b.data));
      setMovimentos(juntos);
      setArquivos((a) => [...a, ...lidos]);
      // Período: o mês que mais aparece no extrato.
      const contagem = {};
      novos.forEach((m) => { contagem[m.data.slice(0, 7)] = (contagem[m.data.slice(0, 7)] ?? 0) + 1; });
      const mes = Object.entries(contagem).sort((a, b) => b[1] - a[1])[0][0];
      const p = mesInteiro(`${mes}-01`);
      setDe(p.de);
      setAte(p.ate);
      setAviso(`${novos.length} movimentos lidos (${lidos.map((l) => `${l.nome}: ${l.formato}`).join(", ")}). Período ajustado para ${formatarData(p.de)} a ${formatarData(p.ate)}.`);
    } catch (e) {
      setErro(`Não consegui ler o arquivo: ${e.message ?? e}`);
    } finally {
      setLendo(false);
    }
  };

  const limpar = () => {
    if (!window.confirm("Tirar o extrato desta tela? Os vínculos feitos à mão também são apagados (os dados do app não mudam).")) return;
    setMovimentos([]);
    setArquivos([]);
    setVinculos({});
    setAviso("");
  };

  const vincular = (movId, chaves) => setVinculos((v) => ({ ...v, [movId]: { chaves } }));
  const desfazer = (movId) => setVinculos((v) => {
    const n = { ...v };
    delete n[movId];
    return n;
  });

  /** Recebido/pago de verdade: baixa na venda e no boleto. */
  const pendentesDe = (itens) => itens
    .filter((i) => i.status === "conciliado")
    .flatMap((i) => i.lancamentos.filter((l) => l.situacao === "pendente" && (l.tipo === "venda" || l.tipo === "boleto")).map((l) => ({ l, data: i.movimento.data })));

  const darBaixa = (itens) => {
    const alvos = pendentesDe(itens);
    if (!alvos.length) return;
    const hoje = hojeISO();
    const vendas = new Set(alvos.filter((a) => a.l.tipo === "venda").map((a) => a.l.ref.id));
    const boletos = new Map(alvos.filter((a) => a.l.tipo === "boleto").map((a) => [a.l.ref.id, a.data]));
    setDados((d) => ({
      ...d,
      vendas: d.vendas.map((v) => (vendas.has(v.id) ? { ...v, status: "pago", cobrancaConferidaEm: hoje } : v)),
      boletos: (d.boletos ?? []).map((b) => (boletos.has(b.id) ? { ...b, pago: true, dataPagamento: boletos.get(b.id) } : b)),
    }));
    setAviso(`Baixa dada: ${vendas.size} ${vendas.size === 1 ? "venda recebida" : "vendas recebidas"} e ${boletos.size} ${boletos.size === 1 ? "pagamento programado pago" : "pagamentos programados pagos"}.`);
  };

  const lancarDespesa = (item, { categoria, descricao, data }) => {
    const id = novoId();
    setDados((d) => ({
      ...d,
      despesas: [...d.despesas, {
        id, data, categoria, descricao, valor: Math.abs(item.movimento.valor),
        comprovantePath: "", comprovanteNome: "", criadoEm: new Date().toISOString(),
      }],
    }));
    vincular(item.movimento.id, [`despesas:${id}`]);
    setModal(null);
  };

  const vendasDe = (lancs) => lancs.filter((l) => l.tipo === "venda");
  /** Uma linha por pedido: o que se confere, NF a NF, com o relatório do banco. */
  const pedidosENfs = () => resultado.itens.flatMap((i) => vendasDe(i.lancamentos).map((l) => ({
    nf: l.nf || "sem NF", pedido: l.pedido, cliente: l.cliente, vencimento: formatarData(l.data),
    valorPedido: l.valores[0], dataBanco: formatarData(i.movimento.data), valorBanco: i.movimento.valor,
    historico: i.movimento.descricao, situacao: STATUS[i.status].rotulo + (i.agrupado ? ` (${i.lancamentos.length} pedidos num crédito)` : ""),
  }))).concat(resultado.semExtrato.filter((l) => l.tipo === "venda").map((l) => ({
    nf: l.nf || "sem NF", pedido: l.pedido, cliente: l.cliente, vencimento: formatarData(l.data),
    valorPedido: l.valores[0], dataBanco: "", valorBanco: "", historico: "",
    situacao: l.situacao === "pago" ? "Paga no app, não caiu no banco" : "Não recebida",
  })));

  const exportarPdfNfs = () => {
    const linhas = pedidosENfs().map((x) => ({
      ...x, valorPedido: brl(x.valorPedido), valorBanco: x.valorBanco === "" ? "—" : brl(x.valorBanco), dataBanco: x.dataBanco || "—",
    }));
    exportarPdf(`conciliacao-nfs-${de}-a-${ate}`, `Conciliação bancária — ${formatarData(de)} a ${formatarData(ate)}`, [{
      titulo: "Pedidos e NFs x extrato do banco",
      colunas: [
        { chave: "nf", rotulo: "NF" }, { chave: "pedido", rotulo: "Pedido" }, { chave: "cliente", rotulo: "Cliente" },
        { chave: "vencimento", rotulo: "Vencimento" }, { chave: "valorPedido", rotulo: "Valor pedido" },
        { chave: "dataBanco", rotulo: "Data banco" }, { chave: "valorBanco", rotulo: "Valor banco" }, { chave: "situacao", rotulo: "Situação" },
      ],
      linhas,
    }]);
  };

  const exportar = () => {
    const juntar = (lancs, campo) => vendasDe(lancs).map((l) => l[campo]).filter(Boolean).join(", ");
    const linhas = resultado.itens.map((i) => ({
      data: formatarData(i.movimento.data),
      descricao: i.movimento.descricao,
      documento: i.movimento.documentos.map(mascaraDoc).join(" "),
      valor: i.movimento.valor,
      situacao: STATUS[i.status].rotulo + (i.agrupado ? " (agrupado)" : "") + (i.manual ? " (à mão)" : ""),
      nfs: juntar(i.lancamentos, "nf"),
      pedidos: juntar(i.lancamentos, "pedido"),
      lancamento: i.status === "ignorado" ? i.motivo : i.lancamentos.map((l) => `${TIPO[l.tipo]}: ${l.descricao} (${formatarData(l.data)})`).join(" | "),
      valorSistema: i.lancamentos.reduce((s, l) => s + l.valores[0], 0) || "",
      diferenca: i.diferenca ?? "",
    }));
    const porPedido = pedidosENfs();
    const sem = resultado.semExtrato.map((l) => ({
      tipo: TIPO[l.tipo], data: formatarData(l.data), nf: l.nf ?? "", pedido: l.pedido ?? "",
      descricao: l.descricao, valor: l.sentido * l.valores[0], situacao: l.situacao,
    }));
    exportarXlsx(`conciliacao-${de}-a-${ate}`, [
      { nome: "Extrato x sistema", colunas: [
        { chave: "data", rotulo: "Data" }, { chave: "descricao", rotulo: "Histórico" }, { chave: "documento", rotulo: "CNPJ/CPF" },
        { chave: "valor", rotulo: "Valor" }, { chave: "situacao", rotulo: "Situação" }, { chave: "nfs", rotulo: "NF(s)" },
        { chave: "pedidos", rotulo: "Pedido(s)" }, { chave: "lancamento", rotulo: "Lançamento no app" },
        { chave: "valorSistema", rotulo: "Valor no app" }, { chave: "diferenca", rotulo: "Diferença" },
      ], linhas },
      { nome: "Pedidos e NFs", colunas: [
        { chave: "nf", rotulo: "NF" }, { chave: "pedido", rotulo: "Pedido" }, { chave: "cliente", rotulo: "Cliente" },
        { chave: "vencimento", rotulo: "Vencimento" }, { chave: "valorPedido", rotulo: "Valor do pedido" },
        { chave: "dataBanco", rotulo: "Data no banco" }, { chave: "valorBanco", rotulo: "Valor no banco" },
        { chave: "historico", rotulo: "Histórico do banco" }, { chave: "situacao", rotulo: "Situação" },
      ], linhas: porPedido },
      { nome: "No app sem extrato", colunas: [
        { chave: "tipo", rotulo: "Tipo" }, { chave: "data", rotulo: "Data" }, { chave: "nf", rotulo: "NF" }, { chave: "pedido", rotulo: "Pedido" },
        { chave: "descricao", rotulo: "Descrição" }, { chave: "valor", rotulo: "Valor" }, { chave: "situacao", rotulo: "Situação" },
      ], linhas: sem },
    ]);
  };

  const { resumo } = resultado;
  const visiveis = resultado.itens
    .filter((i) => sentido === "todos" || (sentido === "entradas" ? i.movimento.valor > 0 : i.movimento.valor < 0))
    .filter((i) => filtro === "todos"
      || (filtro === "pendencias" ? ["provavel", "divergente", "sem_lancamento"].includes(i.status) : i.status === filtro));
  const semExtratoVisivel = resultado.semExtrato
    .filter((l) => sentido === "todos" || (sentido === "entradas" ? l.sentido > 0 : l.sentido < 0));
  const aBaixar = pendentesDe(resultado.itens).length;
  const pct = resumo.total ? Math.round(((resumo.conciliados + resumo.ignorados) / resumo.total) * 100) : 0;
  const periodoRapido = [
    ...(extremos ? [{ rotulo: "Mês do extrato", ...mesInteiro(extremos.ate) }] : []),
    { rotulo: "Mês passado", ...mesAnterior(hojeISO()) },
    { rotulo: "Este mês", ...mesInteiro(hojeISO()) },
    ...(extremos ? [{ rotulo: "Extrato inteiro", ...extremos }] : []),
  ];

  return (
    <div>
      <Card style={{ marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between" }}>
          <div style={{ minWidth: 0, flex: "1 1 280px" }}>
            <h3 style={{ margin: "0 0 4px", color: COLORS.cinzaEscuro, fontSize: 17 }}>Extrato bancário</h3>
            <div style={{ fontSize: 13, color: COLORS.cinza, lineHeight: 1.5 }}>
              {movimentos.length
                ? <>{movimentos.length} movimentos de {formatarData(extremos.de)} a {formatarData(extremos.ate)} · {arquivos.map((a) => a.nome).join(", ")}</>
                : <>Envie o extrato do mês: <strong>OFX</strong> (o melhor — no internet banking, Extrato → Exportar), CSV, Excel ou PDF. Pode enviar mais de um (várias contas).</>}
            </div>
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <label style={{ display: "inline-flex", alignItems: "center", gap: 7, padding: "9px 18px", borderRadius: 8, fontWeight: 600, fontSize: 14, cursor: lendo ? "wait" : "pointer", background: COLORS.verde, color: COLORS.branco, opacity: lendo ? 0.6 : 1 }}>
              <Icon name="anexo" size={16} color={COLORS.branco} /> {lendo ? "Lendo…" : movimentos.length ? "Adicionar extrato" : "Enviar extrato"}
              <input type="file" hidden multiple disabled={lendo} accept=".ofx,.qfx,.csv,.txt,.xlsx,.xls,.ods,.pdf,application/pdf"
                onChange={(e) => { const l = [...(e.target.files ?? [])]; e.target.value = ""; aoEscolher(l); }} />
            </label>
            {movimentos.length > 0 && <Btn variant="secondary" icon="trash" onClick={limpar}>Limpar</Btn>}
          </div>
        </div>

        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end", marginTop: 16 }}>
          <div style={{ width: 160 }}><Input label="De" type="date" value={de} onChange={(e) => setDe(e.target.value)} /></div>
          <div style={{ width: 160 }}><Input label="Até" type="date" value={ate} onChange={(e) => setAte(e.target.value)} /></div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", paddingBottom: 2 }}>
            {periodoRapido.map((p) => {
              const ativo = p.de === de && p.ate === ate;
              return (
                <button key={p.rotulo} type="button" onClick={() => { setDe(p.de); setAte(p.ate); }}
                  style={{ padding: "7px 12px", borderRadius: 20, border: "none", cursor: "pointer", fontSize: 12.5, fontWeight: ativo ? 700 : 500, background: ativo ? COLORS.verde : COLORS.cinzaClaro, color: ativo ? COLORS.branco : COLORS.cinzaEscuro }}>
                  {p.rotulo}
                </button>
              );
            })}
          </div>
        </div>

        {erro && <div role="alert" style={{ marginTop: 14, background: TONS.ruim.bg, color: TONS.ruim.cor, borderRadius: 8, padding: "9px 12px", fontSize: 13 }}>{erro}</div>}
        {aviso && <div role="status" style={{ marginTop: 14, background: TONS.ok.bg, color: TONS.ok.cor, borderRadius: 8, padding: "9px 12px", fontSize: 13 }}>{aviso}</div>}
      </Card>

      {movimentos.length === 0 ? (
        <Card>
          <div style={{ fontSize: 14, color: COLORS.cinzaEscuro, lineHeight: 1.6 }}>
            <strong>Como funciona</strong>
            <ul style={{ margin: "6px 0 0", paddingLeft: 20 }}>
              <li><strong>Entradas</strong> são casadas com as <strong>vendas</strong> pelo CNPJ/CPF do cliente (ficha da loja ou da rede), pelo valor e pelo vencimento. Rede que paga vários pedidos num PIX só também é achada.</li>
              <li><strong>Saídas</strong> são casadas com a Programação de pagamentos, Despesas, Folha, Compras de fruta e Combustível — o CNPJ do fornecedor vem das notas recebidas.</li>
              <li>O que não bate aparece para resolver: confirmar, vincular à mão, lançar a despesa que faltou ou ignorar (tarifa, transferência entre contas).</li>
              <li>No fim, um botão dá baixa nas vendas recebidas e nos boletos pagos de uma vez.</li>
            </ul>
          </div>
        </Card>
      ) : (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 14, marginBottom: 16 }}>
            <StatCard icon="vendas" label="Entradas no extrato" value={brl(resumo.entradas)} color={COLORS.verde} />
            <StatCard icon="financeiro" label="Saídas no extrato" value={brl(resumo.saidas)} color={COLORS.vermelho} />
            <StatCard icon="check" label="Conciliados" value={`${pct}%`} sub={`${resumo.conciliados} de ${resumo.total} movimentos · ${brl(resumo.valorConciliado)}`} color={COLORS.verde} />
            <StatCard icon="alert" label="Pendências" value={String(resumo.provaveis + resumo.divergentes + resumo.semLancamento)}
              sub={`${resumo.divergentes} divergentes · ${resumo.provaveis} prováveis · ${resumo.semLancamento} sem lançamento`} color={COLORS.laranjaEscuro} />
            <StatCard icon="folha" label="No app, fora do extrato" value={String(resumo.semExtrato)} sub="lançamentos do período sem movimento" color={COLORS.azul} />
          </div>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
            <FiltroPills selecionado={filtro} aoSelecionar={setFiltro} opcoes={[
              { valor: "pendencias", rotulo: `A resolver (${resumo.provaveis + resumo.divergentes + resumo.semLancamento})` },
              { valor: "conciliado", rotulo: `Conciliados (${resumo.conciliados})` },
              { valor: "divergente", rotulo: `Divergentes (${resumo.divergentes})` },
              { valor: "provavel", rotulo: `Prováveis (${resumo.provaveis})` },
              { valor: "sem_lancamento", rotulo: `Sem lançamento (${resumo.semLancamento})` },
              { valor: "ignorado", rotulo: `Ignorados (${resumo.ignorados})` },
              { valor: "todos", rotulo: "Todos" },
            ]} />
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Select value={sentido} onChange={(e) => setSentido(e.target.value)} options={[
                { value: "todos", label: "Entradas e saídas" }, { value: "entradas", label: "Só entradas" }, { value: "saidas", label: "Só saídas" },
              ]} />
              {aBaixar > 0 && <Btn icon="check" onClick={() => darBaixa(resultado.itens)} title="Marca como pagas as vendas e os boletos que bateram com o extrato">Dar baixa em {aBaixar}</Btn>}
              <Btn variant="secondary" icon="barras" onClick={exportar} title="Planilha com o extrato x app, os pedidos com o número da NF e o que ficou fora do extrato">Excel</Btn>
              <Btn variant="secondary" icon="folha" onClick={exportarPdfNfs} title="Relatório dos pedidos com o número da NF, para conferir com o relatório do banco">PDF das NFs</Btn>
            </div>
          </div>

          <Card style={{ padding: 0, marginBottom: 20 }}>
            <TabelaRolavel>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr style={{ borderBottom: `1px solid ${COLORS.cinzaClaro}` }}>
                    <th style={th}>Data</th><th style={th}>Histórico do banco</th><th style={{ ...th, textAlign: "right" }}>Valor</th>
                    <th style={th}>Situação</th><th style={th}>No app</th><th style={th}>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {visiveis.length === 0 && (
                    <tr><td colSpan={6} style={{ ...td, textAlign: "center", color: COLORS.cinza, padding: 28 }}>
                      {resultado.itens.length ? "Nada neste filtro. 👍" : "Nenhum movimento do extrato dentro do período escolhido."}
                    </td></tr>
                  )}
                  {visiveis.map((i) => {
                    const m = i.movimento;
                    const st = STATUS[i.status];
                    const baixar = pendentesDe([i]).length;
                    return (
                      <tr key={m.id} style={{ borderBottom: `1px solid ${COLORS.cinzaClaro}` }}>
                        <td style={{ ...td, whiteSpace: "nowrap" }}>{formatarData(m.data)}</td>
                        <td style={{ ...td, maxWidth: 320 }}>
                          <div style={{ wordBreak: "break-word" }}>{m.descricao || "—"}</div>
                          {m.documentos.length > 0 && (
                            <div style={{ fontSize: 11.5, color: COLORS.azul, marginTop: 3, fontWeight: 600 }}>
                              {m.documentos.map(mascaraDoc).join(" · ")}
                              {m.documentos.flatMap((d) => nomesDoDoc.get(d) ?? []).slice(0, 1).map((n) => ` — ${n}`)}
                            </div>
                          )}
                        </td>
                        <td style={{ ...td, textAlign: "right", fontWeight: 700, color: valorCor(m.valor), whiteSpace: "nowrap" }}>{brl(m.valor)}</td>
                        <td style={td}>
                          <Selo tom={st.tom}>{st.rotulo}</Selo>
                          {i.agrupado && <div style={{ fontSize: 11.5, color: COLORS.cinza, marginTop: 4 }}>{i.lancamentos.length} lançamentos juntos</div>}
                          {i.manual && <div style={{ fontSize: 11.5, color: COLORS.cinza, marginTop: 4 }}>vinculado à mão</div>}
                        </td>
                        <td style={{ ...td, maxWidth: 320 }}>
                          {i.status === "ignorado" && <span style={{ color: COLORS.cinza }}>{i.motivo}</span>}
                          {i.lancamentos.map((l) => (
                            <div key={l.chave} style={{ marginBottom: 4 }}>
                              <span style={{ fontWeight: 600 }}>{l.descricao}</span>
                              <div style={{ fontSize: 11.5, color: COLORS.cinza }}>
                                {TIPO[l.tipo]} · {formatarData(l.data)} · {brl(l.valores[0])}
                                {l.situacao === "pendente" && <span style={{ color: "#856404", fontWeight: 600 }}> · em aberto</span>}
                              </div>
                            </div>
                          ))}
                          {i.diferenca !== null && i.diferenca !== 0 && (
                            <div style={{ fontSize: 12, fontWeight: 700, color: "#856404" }}>
                              Diferença: {brl(i.diferenca)} {i.diferenca > 0 ? "(banco a mais)" : "(banco a menos)"}
                            </div>
                          )}
                          {i.status === "sem_lancamento" && <span style={{ color: COLORS.cinza }}>Nada lançado no app</span>}
                        </td>
                        <td style={td}>
                          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                            {i.status === "provavel" && <button type="button" style={linkBtn()} onClick={() => vincular(m.id, i.lancamentos.map((l) => l.chave))}>Confirmar</button>}
                            {i.status === "divergente" && <button type="button" style={linkBtn()} title="É este lançamento mesmo; a diferença fica registrada (taxa, desconto, juros…)" onClick={() => vincular(m.id, i.lancamentos.map((l) => l.chave))}>Aceitar diferença</button>}
                            {baixar > 0 && <button type="button" style={linkBtn()} onClick={() => darBaixa([i])} title="Marca a venda como recebida / o boleto como pago">Dar baixa</button>}
                            {i.status !== "ignorado" && !i.manual && <button type="button" style={linkBtn(COLORS.azul)} onClick={() => setModal({ tipo: "vincular", item: i })}>{i.lancamentos.length ? "Trocar" : "Vincular"}</button>}
                            {i.status === "sem_lancamento" && m.valor < 0 && <button type="button" style={linkBtn(COLORS.laranjaEscuro)} onClick={() => setModal({ tipo: "despesa", item: i })}>Lançar despesa</button>}
                            {["sem_lancamento", "provavel", "divergente"].includes(i.status) && <button type="button" style={linkBtn(COLORS.cinza)} onClick={() => setModal({ tipo: "ignorar", item: i })}>Ignorar</button>}
                            {(i.manual || i.status === "ignorado") && <button type="button" style={linkBtn(COLORS.cinza)} onClick={() => desfazer(m.id)}>Desfazer</button>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TabelaRolavel>
          </Card>

          <h3 style={{ color: COLORS.cinzaEscuro, fontSize: 16, margin: "0 0 4px" }}>No app, sem movimento no extrato</h3>
          <p style={{ fontSize: 13, color: COLORS.cinza, margin: "0 0 12px" }}>
            Lançamentos de {formatarData(de)} a {formatarData(ate)} que não apareceram no banco: venda que não foi recebida, despesa paga em dinheiro, boleto que não saiu da conta…
          </p>
          <Card style={{ padding: 0 }}>
            <TabelaRolavel>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr style={{ borderBottom: `1px solid ${COLORS.cinzaClaro}` }}>
                    <th style={th}>Data</th><th style={th}>Tipo</th><th style={th}>NF</th><th style={th}>Descrição</th><th style={{ ...th, textAlign: "right" }}>Valor</th><th style={th}>Situação no app</th>
                  </tr>
                </thead>
                <tbody>
                  {semExtratoVisivel.length === 0 && (
                    <tr><td colSpan={6} style={{ ...td, textAlign: "center", color: COLORS.cinza, padding: 24 }}>Tudo que está no app no período passou pelo banco.</td></tr>
                  )}
                  {semExtratoVisivel.map((l) => (
                    <tr key={l.chave} style={{ borderBottom: `1px solid ${COLORS.cinzaClaro}` }}>
                      <td style={{ ...td, whiteSpace: "nowrap" }}>{formatarData(l.data)}</td>
                      <td style={td}>{TIPO[l.tipo]}</td>
                      <td style={{ ...td, whiteSpace: "nowrap", fontWeight: 600 }}>{l.tipo === "venda" ? (l.nf || <span style={{ color: COLORS.cinza, fontWeight: 400 }}>sem NF</span>) : "—"}</td>
                      <td style={td}>{l.descricao}</td>
                      <td style={{ ...td, textAlign: "right", fontWeight: 700, color: valorCor(l.sentido), whiteSpace: "nowrap" }}>{brl(l.sentido * l.valores[0])}</td>
                      <td style={td}>
                        {l.tipo === "venda"
                          ? (l.situacao === "pago" ? <Selo tom="atencao" title="Marcada como paga, mas o dinheiro não apareceu no extrato">Paga no app, não caiu</Selo> : <Selo tom="ruim">Não recebida</Selo>)
                          : l.situacao === "pendente" ? <Selo tom="neutro">Em aberto</Selo> : <Selo tom="atencao">Paga, sem saída no banco</Selo>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TabelaRolavel>
          </Card>
          <p style={{ fontSize: 12, color: COLORS.cinza, marginTop: 12 }}>
            O extrato e os vínculos feitos à mão ficam guardados neste aparelho. Baixas e despesas lançadas aqui vão para o app como sempre.
          </p>
        </>
      )}

      {modal?.tipo === "vincular" && (
        <Vincular item={modal.item} lancamentos={lancamentos} usados={usados}
          aoConfirmar={(chaves) => { vincular(modal.item.movimento.id, chaves); setModal(null); }} aoFechar={() => setModal(null)} />
      )}
      {modal?.tipo === "despesa" && (
        <LancarDespesa item={modal.item} categorias={categorias} aoConfirmar={(f) => lancarDespesa(modal.item, f)} aoFechar={() => setModal(null)} />
      )}
      {modal?.tipo === "ignorar" && (
        <Ignorar item={modal.item} aoConfirmar={(motivo) => { setVinculos((v) => ({ ...v, [modal.item.movimento.id]: { ignorado: true, motivo } })); setModal(null); }} aoFechar={() => setModal(null)} />
      )}
    </div>
  );
}
