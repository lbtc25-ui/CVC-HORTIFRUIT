import { useMemo, useState } from "react";

import { Btn, Card, Icon, Input, Modal, Select, StatCard, TabelaRolavel } from "../components/ui";
import NumeroPedido from "../components/NumeroPedido";
import { formatarData, nomeDoMes } from "../lib/datas";
import { novoId } from "../lib/mappers";
import { nomeDoCliente } from "../lib/notas";
import {
  buscarNotaPorIntegrationId,
  camposDaNotaAutorizada,
  cancelarNfeDaVenda,
  cfopRemessaVasilhame,
  consultarNotaSpedy,
  danfeUrlSpedy,
  emitirNotaRemessaIfco,
  xmlUrlSpedy,
  EMISSAO_NFE_DESABILITADA,
  AVISO_EMISSAO_DESABILITADA,
} from "../lib/spedy";
import { COLORS, brl } from "../lib/tema";

/**
 * Remessas de caixas IFCO — NF-e de saída CFOP 5.920 (6.920 fora de SE),
 * "Remessa de vasilhame". As caixas vão ao cliente com a fruta e voltam
 * vazias; a nota acompanha a saída delas. Não é venda: não mexe em
 * faturamento, estoque nem cobrança. A remessa pode sair a partir de um
 * pedido que foi em IFCO (cliente e caixas já preenchidos) ou avulsa.
 */

const STATUS = {
  autorizada: { rotulo: "Autorizada", bg: "#D8F3DC", cor: "#2D6A4F" },
  processando: { rotulo: "Processando", bg: "#FFF3CD", cor: "#856404" },
  rejeitada: { rotulo: "Recusada", bg: "#FFEBEE", cor: "#C62828" },
  cancelada: { rotulo: "Cancelada", bg: "#ECEFF1", cor: "#546E7A" },
};

const Chip = ({ status }) => {
  const s = STATUS[status] ?? { rotulo: status || "—", bg: COLORS.cinzaClaro, cor: COLORS.cinzaEscuro };
  return (
    <span style={{ background: s.bg, color: s.cor, padding: "3px 9px", borderRadius: 20, fontSize: 12, fontWeight: 600, whiteSpace: "nowrap" }}>
      {s.rotulo}
    </span>
  );
};

const SEM_REMESSAS = [];
const CHAVE_VALOR_CAIXA = "remessa-ifco-valor-caixa";

const lerValorCaixa = () => {
  try { return localStorage.getItem(CHAVE_VALOR_CAIXA) || ""; } catch { return ""; }
};
const gravarValorCaixa = (v) => {
  try { localStorage.setItem(CHAVE_VALOR_CAIXA, String(v)); } catch { /* sem armazenamento: só não lembra */ }
};

const dataDa = (r) => r.emitidaEm || r.criadoEm || "";
const mesDa = (r) => String(dataDa(r)).slice(0, 7);
const valendo = (r) => r.nfeStatus === "autorizada" || r.nfeStatus === "processando";

const atualizarRemessa = (setDados, id, campos) =>
  setDados((d) => ({
    ...d,
    remessas: (d.remessas ?? []).map((r) => (r.id === id ? { ...r, ...campos } : r)),
  }));

/** Janela de emissão. `vendaInicial` já vem escolhida quando se abre por um pedido. */
export const EmitirRemessaModal = ({ dados, setDados, vendaInicial, onClose }) => {
  const remessas = dados.remessas ?? SEM_REMESSAS;
  const comRemessa = useMemo(
    () => new Set(remessas.filter((r) => r.vendaId && valendo(r)).map((r) => r.vendaId)),
    [remessas]
  );
  // Pedidos que foram em IFCO, mais recentes primeiro.
  const pedidosIfco = useMemo(
    () => dados.vendas
      .filter((v) => Number(v.caixasIfco) > 0)
      .sort((a, b) => String(b.data).localeCompare(String(a.data)) || (b.numero ?? 0) - (a.numero ?? 0))
      .slice(0, 200),
    [dados.vendas]
  );
  const lojasOrdenadas = useMemo(
    () => [...dados.lojas].sort((a, b) => nomeDoCliente(dados, a.id).localeCompare(nomeDoCliente(dados, b.id))),
    [dados]
  );

  const inicial = vendaInicial ?? pedidosIfco.find((v) => !comRemessa.has(v.id));
  const [vendaId, setVendaId] = useState(inicial?.id ?? "");
  const [lojaId, setLojaId] = useState(inicial?.lojaId ?? "");
  const [caixas, setCaixas] = useState(inicial ? String(inicial.caixasIfco || "") : "");
  const [valorCaixa, setValorCaixa] = useState(lerValorCaixa);
  const [observacao, setObservacao] = useState("");
  const [emitindo, setEmitindo] = useState(false);

  const venda = dados.vendas.find((v) => v.id === vendaId);
  const loja = dados.lojas.find((l) => l.id === lojaId);
  const qtd = Math.round(Number(String(caixas).replace(",", ".")) || 0);
  const unitario = Number(String(valorCaixa).replace(",", ".")) || 0;
  const total = Number((qtd * unitario).toFixed(2));
  const cfop = loja ? cfopRemessaVasilhame(loja) : 5920;
  const pronto = loja && qtd > 0 && unitario > 0;

  const escolherVenda = (id) => {
    setVendaId(id);
    const v = dados.vendas.find((x) => x.id === id);
    if (v) {
      setLojaId(v.lojaId);
      setCaixas(String(v.caixasIfco || ""));
    }
  };

  const emitir = async () => {
    if (!pronto || emitindo) return;
    if (venda && comRemessa.has(venda.id) && !confirm(
      `O pedido #${venda.numero ?? "—"} já tem uma remessa de caixas IFCO. Emitir outra mesmo assim?`
    )) return;

    gravarValorCaixa(unitario);
    const id = novoId();
    const agora = new Date().toISOString();
    setDados((d) => ({
      ...d,
      remessas: [...(d.remessas ?? []), {
        id, vendaId: venda?.id ?? "", lojaId: loja.id, caixas: qtd, valorUnitario: unitario, valor: total,
        cfop, observacao: observacao.trim(), nfeStatus: "processando", criadoEm: agora,
      }],
    }));

    setEmitindo(true);
    let criada = false;
    try {
      const campos = await emitirNotaRemessaIfco({
        id, loja, caixas: qtd, valorUnitario: unitario, venda, observacao,
        aoCriar: (spedyId) => { criada = true; atualizarRemessa(setDados, id, { spedyId }); },
      });
      atualizarRemessa(setDados, id, campos);
      onClose();
    } catch (erro) {
      if (!criada) {
        // A Spedy nem aceitou a nota: nada fiscal aconteceu, some o registro.
        setDados((d) => ({ ...d, remessas: (d.remessas ?? []).filter((r) => r.id !== id) }));
      } else if (/rejeitada/i.test(erro.message)) {
        atualizarRemessa(setDados, id, { nfeStatus: "rejeitada", nfeErro: erro.message });
      }
      // Criada e ainda sem resposta: continua "processando" — o botão Conferir resolve.
      alert(`Nota de remessa não autorizada:\n${erro.message}`);
    } finally {
      setEmitindo(false);
    }
  };

  return (
    <Modal title="Emitir remessa de caixas IFCO" onClose={emitindo ? () => {} : onClose}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <Select label="Pedido (opcional)" value={vendaId} onChange={(e) => escolherVenda(e.target.value)}
          options={[
            { value: "", label: "Remessa avulsa — sem pedido" },
            ...pedidosIfco.map((v) => ({
              value: v.id,
              label: `#${v.numero ?? "—"} · ${nomeDoCliente(dados, v.lojaId)} · ${formatarData(v.data)} · ${v.caixasIfco} caixa(s)` +
                (v.nfeNumero ? ` · NF ${v.nfeNumero}` : "") + (comRemessa.has(v.id) ? " · já tem remessa" : ""),
            })),
          ]} />

        <Select label="Cliente que recebe as caixas *" value={lojaId} onChange={(e) => setLojaId(e.target.value)}
          disabled={!!venda}
          options={[{ value: "", label: "Escolha o cliente" }, ...lojasOrdenadas.map((l) => ({ value: l.id, label: nomeDoCliente(dados, l.id) }))]} />

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
          <Input label="Quantidade de caixas *" type="number" inputMode="numeric" min="1" step="1"
            value={caixas} onChange={(e) => setCaixas(e.target.value)} />
          <Input label="Valor de cada caixa (R$) *" type="number" inputMode="decimal" min="0" step="0.01"
            placeholder="ex.: 25,00" value={valorCaixa} onChange={(e) => setValorCaixa(e.target.value)} />
        </div>

        <Input label="Observação na nota" placeholder="Ex.: caixas IFCO RPC 6416" value={observacao}
          onChange={(e) => setObservacao(e.target.value)} maxLength={200} />

        <div style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 12, color: COLORS.cinza, lineHeight: 1.5 }}>
          <Icon name="alert" size={15} color={COLORS.cinza} />
          <span>
            NF-e de saída, natureza <b>Remessa de vasilhame</b>, CFOP <b>{cfop === 5920 ? "5.920" : "6.920"}</b>
            {cfop === 6920 ? " (cliente fora de Sergipe)" : ""}, sem cobrança. ICMS isento (Convênio ICMS 88/91),
            PIS/COFINS sem incidência. Não entra no faturamento, no estoque nem na cobrança.
            {venda && <><br />A nota cita o pedido #{venda.numero ?? "—"}{venda.nfeNumero ? ` e a NF ${venda.nfeNumero}` : ""}.</>}
          </span>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <strong style={{ color: COLORS.cinzaEscuro }}>Valor da nota: {brl(total)}</strong>
          <Btn onClick={emitir} disabled={!pronto || emitindo}>
            {emitindo ? "Emitindo…" : "Emitir remessa"}
          </Btn>
        </div>
      </div>
    </Modal>
  );
};

const Remessas = ({ dados, setDados }) => {
  const remessas = dados.remessas ?? SEM_REMESSAS;
  const [modal, setModal] = useState(false);
  const [mes, setMes] = useState("");
  const [ocupado, setOcupado] = useState(null);

  const ordenadas = useMemo(
    () => [...remessas].sort((a, b) => String(dataDa(b)).localeCompare(String(dataDa(a)))),
    [remessas]
  );
  const meses = useMemo(() => [...new Set(ordenadas.map(mesDa).filter(Boolean))].sort().reverse(), [ordenadas]);
  const mesAtivo = mes || meses[0] || "";
  const doMes = ordenadas.filter((r) => !mesAtivo || mesDa(r) === mesAtivo);
  const autorizadas = doMes.filter((r) => r.nfeStatus === "autorizada");

  const conferir = async (r) => {
    setOcupado(r.id);
    try {
      // Sem o id da Spedy: o app foi fechado/recarregado no meio da emissão.
      // A nota vai com integrationId = id da remessa, então dá para achá-la.
      const nota = r.spedyId ? await consultarNotaSpedy(r.spedyId) : await buscarNotaPorIntegrationId(r.id);
      if (!nota) {
        if (confirm(
          "A Spedy não tem nenhuma nota desta remessa: a emissão foi interrompida antes de a nota ser enviada " +
          "(nada fiscal aconteceu).\n\nApagar este registro para emitir a remessa de novo?"
        )) setDados((d) => ({ ...d, remessas: (d.remessas ?? []).filter((x) => x.id !== r.id) }));
        return;
      }
      if (!r.spedyId) atualizarRemessa(setDados, r.id, { spedyId: nota.id });
      if (nota?.status === "authorized") atualizarRemessa(setDados, r.id, camposDaNotaAutorizada(nota));
      else if (nota?.status === "rejected") {
        const motivo = nota.processingDetail?.message || nota.processingDetail?.code || "motivo não informado";
        atualizarRemessa(setDados, r.id, { nfeStatus: "rejeitada", nfeErro: `Nota rejeitada pela SEFAZ: ${motivo}` });
      } else alert(`A Spedy ainda informa a nota como "${nota?.status ?? "?"}". Confira de novo em instantes.`);
    } catch (erro) {
      alert(`Não deu para conferir:\n${erro.message}`);
    } finally {
      setOcupado(null);
    }
  };

  const cancelar = async (r) => {
    const motivo = window.prompt(`Motivo do cancelamento da remessa ${r.numero ?? ""} — mínimo 15 caracteres:`);
    if (!motivo || !motivo.trim()) return;
    if (motivo.trim().length < 15) { alert("O motivo precisa ter pelo menos 15 caracteres (exigência da SEFAZ)."); return; }
    setOcupado(r.id);
    try {
      await cancelarNfeDaVenda({ spedyId: r.spedyId, motivo: motivo.trim() });
      atualizarRemessa(setDados, r.id, { nfeStatus: "cancelada", nfeErro: "", observacao: `Cancelada: ${motivo.trim()}` });
    } catch (erro) {
      alert(`Não deu para cancelar:\n${erro.message}`);
    } finally {
      setOcupado(null);
    }
  };

  const apagar = (r) => {
    if (!confirm("Apagar o registro desta remessa recusada? Ela não teve efeito fiscal.")) return;
    setDados((d) => ({ ...d, remessas: (d.remessas ?? []).filter((x) => x.id !== r.id) }));
  };

  const link = { color: COLORS.verde, fontWeight: 600, fontSize: 13, textDecoration: "none" };
  const botao = (cor, bg) => ({ background: bg, border: "none", borderRadius: 6, padding: "4px 10px", cursor: "pointer", color: cor, fontSize: 12, fontWeight: 600 });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: 12 }}>
        <div style={{ minWidth: 180 }}>
          <Select label="Mês" value={mesAtivo} onChange={(e) => setMes(e.target.value)}
            options={meses.length ? meses.map((m) => ({ value: m, label: nomeDoMes(`${m}-01`) })) : [{ value: "", label: "—" }]} />
        </div>
        {EMISSAO_NFE_DESABILITADA
          ? <span style={{ color: COLORS.cinza, fontSize: 13 }}>{AVISO_EMISSAO_DESABILITADA}</span>
          : <Btn icon="plus" onClick={() => setModal(true)}>Emitir remessa de caixas IFCO</Btn>}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 16 }}>
        <StatCard icon="check" label="Remessas no mês" value={autorizadas.length}
          sub={brl(autorizadas.reduce((s, r) => s + (Number(r.valor) || 0), 0))} color={COLORS.verde} />
        <StatCard icon="folha" label="Caixas enviadas" value={autorizadas.reduce((s, r) => s + (Number(r.caixas) || 0), 0)}
          sub="em notas autorizadas" color={COLORS.azul} />
      </div>

      <Card style={{ padding: 0, overflow: "hidden" }}>
        {doMes.length === 0 ? (
          <div style={{ padding: 30, textAlign: "center", color: COLORS.cinza }}>
            Nenhuma remessa {ordenadas.length ? "neste mês" : "emitida ainda"}.{EMISSAO_NFE_DESABILITADA ? "" : " Use “Emitir remessa de caixas IFCO”."}
          </div>
        ) : (
          <TabelaRolavel>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 860 }}>
              <thead style={{ background: COLORS.cinzaClaro }}>
                <tr>
                  {["Data", "Cliente", "Pedido", "Caixas", "Valor", "Nota", "Situação", "Arquivos", ""].map((h) => (
                    <th key={h} style={{ textAlign: "left", fontSize: 12, color: COLORS.cinza, padding: "12px 14px", fontWeight: 600, textTransform: "uppercase", letterSpacing: 0.5, whiteSpace: "nowrap" }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {doMes.map((r) => {
                  const venda = dados.vendas.find((v) => v.id === r.vendaId);
                  const temArquivo = r.spedyId && ["autorizada", "cancelada"].includes(r.nfeStatus);
                  return (
                    <tr key={r.id} style={{ borderTop: `1px solid ${COLORS.cinzaClaro}` }}>
                      <td style={{ padding: "12px 14px", fontSize: 13, whiteSpace: "nowrap" }}>{dataDa(r) ? new Date(dataDa(r)).toLocaleDateString("pt-BR") : "—"}</td>
                      <td style={{ padding: "12px 14px", fontSize: 13 }}>{r.lojaId ? nomeDoCliente(dados, r.lojaId) : "—"}</td>
                      <td style={{ padding: "12px 14px", fontSize: 13, whiteSpace: "nowrap" }}>
                        {venda ? <NumeroPedido venda={venda} dados={dados} setDados={setDados} /> : "avulsa"}
                      </td>
                      <td style={{ padding: "12px 14px", fontSize: 13 }}>{r.caixas}</td>
                      <td style={{ padding: "12px 14px", fontWeight: 700, whiteSpace: "nowrap" }}>{brl(r.valor)}</td>
                      <td style={{ padding: "12px 14px", fontSize: 13, whiteSpace: "nowrap" }}>
                        {r.numero ? `NF ${r.numero}` : "—"}
                        <div style={{ fontSize: 11, color: COLORS.cinza }}>CFOP {r.cfop === 6920 ? "6.920" : "5.920"}</div>
                      </td>
                      <td style={{ padding: "12px 14px" }}>
                        <Chip status={r.nfeStatus} />
                        {(r.nfeErro || r.observacao) && (
                          <div style={{ fontSize: 11, color: COLORS.cinza, marginTop: 4, maxWidth: 220 }} title={r.nfeErro || r.observacao}>
                            {(r.nfeErro || r.observacao).slice(0, 70)}{(r.nfeErro || r.observacao).length > 70 ? "…" : ""}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: "12px 14px", whiteSpace: "nowrap" }}>
                        {temArquivo ? (
                          <div style={{ display: "flex", gap: 10 }}>
                            <a href={danfeUrlSpedy(r.spedyId)} target="_blank" rel="noreferrer" style={link}>DANFE</a>
                            <a href={xmlUrlSpedy(r.spedyId)} download={`NFe-remessa-${r.numero ?? r.id}.xml`} style={link}>XML</a>
                          </div>
                        ) : <span style={{ color: COLORS.cinza, fontSize: 12 }}>—</span>}
                      </td>
                      <td style={{ padding: "12px 14px", whiteSpace: "nowrap" }}>
                        <div style={{ display: "flex", gap: 6 }}>
                          {r.nfeStatus === "processando" && (
                            <button onClick={() => conferir(r)} disabled={ocupado === r.id} style={botao(COLORS.cinzaEscuro, COLORS.cinzaClaro)}>
                              {ocupado === r.id ? "Conferindo…" : "Conferir"}
                            </button>
                          )}
                          {r.nfeStatus === "autorizada" && r.spedyId && (
                            <button onClick={() => cancelar(r)} disabled={ocupado === r.id} style={botao(COLORS.vermelho, "#FFEBEE")}>
                              {ocupado === r.id ? "Cancelando…" : "Cancelar"}
                            </button>
                          )}
                          {r.nfeStatus === "rejeitada" && (
                            <button onClick={() => apagar(r)} style={botao(COLORS.vermelho, "#FFEBEE")}>Apagar</button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TabelaRolavel>
        )}
      </Card>

      {modal && <EmitirRemessaModal dados={dados} setDados={setDados} onClose={() => setModal(false)} />}
    </div>
  );
};

export default Remessas;
