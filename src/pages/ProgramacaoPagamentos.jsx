import { useEffect, useMemo, useRef, useState } from "react";

import LeitorBoleto from "../components/LeitorBoleto";
import { ExportarSecao } from "../components/MenuExportar";
import SininhoPagamentos from "../components/SininhoPagamentos";
import VisorComprovante from "../components/VisorComprovante";
import { Btn, Card, FiltroPills, Icon, Input, Modal, Select, StatCard, TabelaRolavel } from "../components/ui";
import { boletoJaLancado, formatarLinha, lerCodigoBoleto, situacaoDoBoleto } from "../lib/boleto";
import { abrirZips, lerBoletosDoPdf } from "../lib/boletoPdf";
import { TIPOS_COMPROVANTE, enviarArquivoBoleto, urlDoComprovante } from "../lib/comprovantes";
import { formatarData, hojeISO, vencimentoDe } from "../lib/datas";
import { novoId } from "../lib/mappers";
import { COLORS, brl } from "../lib/tema";

/**
 * Programação de pagamentos — as contas a pagar por data de vencimento,
 * igual à do sistema da fazenda.
 *
 * Boleto: o código (câmera, foto, PDF — vários de uma vez — ou digitado) já
 * preenche valor, vencimento e banco. O PDF do boleto fica guardado junto
 * (bucket "despesas-comprovantes", pasta boletos/ — migracao-81) e abre na
 * tela com "Ver boleto". Outras formas (PIX, transferência,
 * cartão…) são digitadas. Tudo aparece num calendário do mês.
 *
 * A conta programada NÃO entra no resultado (DRE). Ao pagar, dá para lançar
 * em Despesas na hora — aí sim ela conta, uma vez só.
 *
 * O sininho (SininhoPagamentos, migracoes 82 e 83) cadastra os avisos de
 * pagamento no celular pelo ntfy: dias, horas, quais contas e como chegam.
 */

const MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const SEMANA = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const FORMAS = ["Boleto", "PIX", "Transferência", "Cartão", "Dinheiro", "Cheque"];

const isoDoDia = (ano, mes, dia) => `${ano}-${String(mes + 1).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
const compacto = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
const soDigitos = (t) => String(t ?? "").replace(/\D/g, "");
const soma = (lista) => lista.reduce((s, b) => s + (Number(b.valor) || 0), 0);
const plural = (n) => `${n} ${n === 1 ? "pagamento" : "pagamentos"}`;
const formaDe = (b) => b.formaPagamento || "Boleto";

const TONS = {
  ok: { bg: COLORS.verdePale, cor: COLORS.verde },
  atencao: { bg: "#FFF3CD", cor: "#856404" },
  ruim: { bg: "#FFEBEE", cor: COLORS.vermelho },
  neutro: { bg: COLORS.cinzaClaro, cor: COLORS.cinzaEscuro },
};

const Selo = ({ tom, children }) => (
  <span style={{ background: TONS[tom].bg, color: TONS[tom].cor, padding: "2px 10px", borderRadius: 20, fontSize: 12, fontWeight: 600, whiteSpace: "nowrap" }}>
    {children}
  </span>
);

const Aviso = ({ tom = "ruim", children }) => (
  <div role={tom === "ruim" ? "alert" : "status"} style={{ background: TONS[tom].bg, color: TONS[tom].cor, borderRadius: 8, padding: "9px 12px", fontSize: 13, lineHeight: 1.45, marginBottom: 12 }}>
    {children}
  </div>
);

const boletoNovo = (extra = {}) => ({
  empresa: "", descricao: "", valor: "", vencimento: "", formaPagamento: "Boleto", categoria: "",
  linhaDigitavel: "", banco: "", chavePix: "", pago: false, dataPagamento: "", observacao: "", despesaId: "",
  arquivoPath: "", arquivoNome: "",
  ...extra,
});

/**
 * Conta de luz, água, imposto: o código traz quem é a empresa. Se um boleto
 * igual já foi lançado, reaproveita o nome e a categoria.
 */
function empresaJaConhecida(boletos, lido) {
  if (lido.tipo !== "arrecadacao") return {};
  const chave = (barras) => barras[1] + barras.slice(15, 19);
  const igual = [...boletos]
    .sort((a, b) => String(b.vencimento).localeCompare(String(a.vencimento)))
    .find((b) => {
      const outro = lerCodigoBoleto(b.linhaDigitavel);
      return !outro.erro && outro.tipo === "arrecadacao" && chave(outro.barras) === chave(lido.barras);
    });
  return igual ? { empresa: igual.empresa, categoria: igual.categoria, descricao: igual.descricao } : {};
}

/** Confere o pagamento antes de gravar. Devolve `{ pronto }` ou `{ erro }`. */
function prepararBoleto(reg, boletos) {
  const valor = Number(reg.valor);
  if (!String(reg.empresa ?? "").trim()) return { erro: "Preencha a empresa (quem recebe)." };
  if (!(valor > 0)) return { erro: "Preencha o valor." };
  if (!reg.vencimento) return { erro: "Preencha o vencimento." };
  const boleto = formaDe(reg) === "Boleto";
  if (boleto && reg.linhaDigitavel) {
    const lido = lerCodigoBoleto(reg.linhaDigitavel);
    if (lido.erro) return { erro: lido.erro };
    const repetido = boletoJaLancado(boletos, reg.linhaDigitavel, reg.id);
    if (repetido) return { erro: `Boleto repetido: este código ${repetido} Não dá para lançar o mesmo boleto duas vezes.` };
  }
  return {
    pronto: {
      ...reg,
      id: reg.id ?? novoId(),
      empresa: reg.empresa.trim(),
      valor: Math.round(valor * 100) / 100,
      formaPagamento: formaDe(reg),
      linhaDigitavel: boleto ? reg.linhaDigitavel : "",
      banco: boleto ? reg.banco : "",
      chavePix: ["PIX", "Transferência"].includes(formaDe(reg)) ? reg.chavePix : "",
      dataPagamento: reg.pago ? reg.dataPagamento || hojeISO() : "",
      criadoEm: reg.criadoEm ?? new Date().toISOString(),
    },
  };
}

const estiloArquivo = {
  display: "inline-flex", alignItems: "center", gap: 7, padding: "9px 18px", borderRadius: 8, fontWeight: 600,
  fontSize: 14, cursor: "pointer", background: COLORS.cinzaClaro, color: COLORS.cinzaEscuro,
};
const th = { textAlign: "left", fontSize: 12, color: COLORS.cinza, padding: "12px 14px", fontWeight: 600, textTransform: "uppercase", letterSpacing: 0.5, whiteSpace: "nowrap" };
const td = { padding: "12px 14px", fontSize: 13 };
const rodape = { display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end", marginTop: 18 };

/**
 * Os outros pagamentos da mesma repetição: mesma empresa e mesma descrição,
 * só mudando o número do fim — "(2/12)", "parcela 2/3", "— 3/10"…
 * Vem em ordem de vencimento, incluindo o próprio. Sem número → só ele mesmo.
 */
function pagamentosDaRepeticao(boletos, boleto) {
  const partes = (b) => {
    const m = String(b.descricao ?? "").trim().match(/^(.*?)\s*(?:[-—–(]\s*)?(?:parcela\s*)?(\d{1,3})\s*\/\s*(\d{1,3})\s*\)?$/i);
    return m && Number(m[2]) <= Number(m[3]) ? { base: m[1].trim().toLowerCase(), total: m[3] } : null;
  };
  const meu = partes(boleto);
  if (!meu) return [boleto];
  const nome = (t) => String(t ?? "").trim().toLowerCase();
  return boletos
    .filter((b) => {
      const p = partes(b);
      return p && p.base === meu.base && p.total === meu.total && nome(b.empresa) === nome(boleto.empresa);
    })
    .sort((a, b) => String(a.vencimento).localeCompare(String(b.vencimento)));
}

// ─── Janela de um pagamento (incluir, editar, apagar) ───────────────────────

function EditorBoleto({ inicial, aviso, dados, categorias, podeRemover, gravar, remover, aoPagar, ver, aoFechar }) {
  const [reg, setReg] = useState(inicial);
  const [erro, setErro] = useState(null);
  const [copiado, setCopiado] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const mudar = (campos) => { setReg((r) => ({ ...r, ...campos })); setErro(null); };
  const forma = formaDe(reg);

  const empresas = useMemo(() => [...new Set([
    ...dados.boletos.map((b) => b.empresa),
    ...dados.fornecedores.map((f) => f.nome),
  ].filter(Boolean))].sort((a, b) => a.localeCompare(b)), [dados.boletos, dados.fornecedores]);

  const opcoesCategoria = [
    { value: "", label: "— escolher ao pagar —" },
    ...[...new Set([...categorias, reg.categoria].filter(Boolean))].map((c) => ({ value: c, label: c })),
  ];

  // O código digitado ou colado preenche banco, valor e vencimento.
  const mudarLinha = (texto) => {
    const lido = lerCodigoBoleto(texto);
    mudar({
      linhaDigitavel: texto,
      ...(lido.erro ? {} : {
        banco: lido.banco,
        ...(lido.valor ? { valor: lido.valor } : {}),
        ...(lido.vencimento ? { vencimento: lido.vencimento } : {}),
      }),
    });
  };

  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(soDigitos(reg.linhaDigitavel));
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2500);
    } catch {
      setErro("Não consegui copiar. Selecione os números e copie à mão.");
    }
  };

  // O arquivo sobe na hora; o pagamento só guarda o caminho ao Salvar.
  const anexar = async (arquivo) => {
    setEnviando(true);
    setErro(null);
    try {
      const { caminho, nome } = await enviarArquivoBoleto(arquivo);
      mudar({ arquivoPath: caminho, arquivoNome: nome });
    } catch (e) {
      setErro(`Não deu para guardar o arquivo: ${e.message ?? e}`);
    } finally {
      setEnviando(false);
    }
  };

  const salvar = () => {
    const { pronto, erro: e } = prepararBoleto(reg, dados.boletos);
    if (e) { setErro(e); return; }
    // Sem código não dá para ter certeza: mesma empresa, valor e vencimento pede confirmação.
    const nome = (t) => String(t ?? "").trim().toLowerCase();
    const parecido = dados.boletos.find((b) => b.id !== pronto.id && nome(b.empresa) === nome(pronto.empresa)
      && Number(b.valor) === pronto.valor && b.vencimento === pronto.vencimento);
    if (parecido && !window.confirm(`Atenção: já existe um pagamento para ${parecido.empresa}, de ${brl(parecido.valor)}, vencendo em ${formatarData(parecido.vencimento)}${parecido.pago ? " (já PAGO)" : ""}.\n\nÉ outro pagamento mesmo? Toque em OK para salvar assim mesmo.`)) return;
    gravar(pronto);
    aoFechar();
  };

  // Pagamento que se repete: pergunta se apaga só este ou os outros meses também.
  // Os já pagos nunca são apagados junto (são histórico do que saiu do caixa).
  const [perguntandoApagar, setPerguntandoApagar] = useState(false);
  const perguntaRef = useRef(null);
  useEffect(() => {
    if (perguntandoApagar) perguntaRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [perguntandoApagar]);
  const repeticao = useMemo(
    () => (inicial.id ? pagamentosDaRepeticao(dados.boletos, dados.boletos.find((b) => b.id === inicial.id) ?? inicial) : []),
    [dados.boletos, inicial],
  );
  const outrosAbertos = repeticao.filter((b) => b.id !== inicial.id && !b.pago);
  const proximosAbertos = outrosAbertos.filter((b) => String(b.vencimento) > String(inicial.vencimento));
  const mesDe = (iso) => (iso ? `${MESES[Number(iso.slice(5, 7)) - 1]?.toLowerCase()}/${iso.slice(0, 4)}` : "");

  const apagarVarios = (ids) => {
    ids.forEach((id) => remover(id));
    aoFechar();
  };

  const apagar = () => {
    if (outrosAbertos.length) { setPerguntandoApagar(true); return; }
    if (!window.confirm("Apagar este pagamento da programação?")) return;
    apagarVarios([reg.id]);
  };

  return (
    <Modal title={reg.id ? `Pagamento — ${formaDe(inicial)}` : "Novo pagamento"} onClose={aoFechar}>
      {aviso && <Aviso tom={aviso[0]}>{aviso[1]}</Aviso>}
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <Input label="Empresa (quem recebe) *" list="prog-empresas" autoComplete="off" value={reg.empresa} onChange={(e) => mudar({ empresa: e.target.value })} />
        <datalist id="prog-empresas">{empresas.map((e) => <option key={e} value={e} />)}</datalist>
        <Input label="Descrição" placeholder="Ex.: Caixas de papelão — parcela 2/3" value={reg.descricao} onChange={(e) => mudar({ descricao: e.target.value })} />
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <Input label="Valor (R$) *" type="number" step="0.01" min="0" inputMode="decimal" value={reg.valor} onChange={(e) => mudar({ valor: e.target.value })} />
          <Input label="Vencimento *" type="date" value={reg.vencimento} onChange={(e) => mudar({ vencimento: e.target.value })} />
          <Select label="Forma de pagamento" value={forma} onChange={(e) => mudar({ formaPagamento: e.target.value })}
            options={[...new Set([...FORMAS, forma])].map((f) => ({ value: f, label: f }))} />
          <Select label="Categoria da despesa" value={reg.categoria} onChange={(e) => mudar({ categoria: e.target.value })} options={opcoesCategoria} />
        </div>
        {forma === "Boleto" && (
          <>
            <Input label="Código do boleto (linha digitável)" inputMode="numeric" value={reg.linhaDigitavel}
              placeholder="Cole ou digite os números: valor, vencimento e banco se preenchem sozinhos"
              onChange={(e) => mudarLinha(e.target.value)} />
            {(reg.banco || reg.linhaDigitavel) && (
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 13, color: COLORS.cinza }}>
                {reg.banco && <span>Banco: <b style={{ color: COLORS.cinzaEscuro }}>{reg.banco}</b></span>}
                {reg.linhaDigitavel && (
                  <Btn variant="ghost" style={{ padding: "6px 12px", fontSize: 13 }} onClick={copiar}>
                    {copiado ? "Código copiado ✓" : "Copiar o código para pagar"}
                  </Btn>
                )}
              </div>
            )}
          </>
        )}
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", fontSize: 13, color: COLORS.cinza }}>
          {reg.arquivoPath && (
            <Btn variant="secondary" icon="olho" style={{ padding: "6px 12px", fontSize: 13 }} onClick={() => ver(reg)}>
              {forma === "Boleto" ? "Ver o boleto" : "Ver o arquivo"}
            </Btn>
          )}
          <label style={{ ...estiloArquivo, padding: "6px 12px", fontSize: 13, opacity: enviando ? 0.6 : 1 }}
            title="PDF ou foto do boleto: fica guardado junto do pagamento">
            <Icon name="anexo" size={15} color={COLORS.cinzaEscuro} />
            {enviando ? "Enviando…" : reg.arquivoPath ? "Trocar o arquivo" : forma === "Boleto" ? "Anexar o PDF do boleto" : "Anexar arquivo"}
            <input type="file" accept={TIPOS_COMPROVANTE} hidden disabled={enviando} onChange={(e) => {
              const arquivo = e.target.files?.[0];
              e.target.value = "";
              if (arquivo) anexar(arquivo);
            }} />
          </label>
          {reg.arquivoNome && <span style={{ overflowWrap: "anywhere" }}>{reg.arquivoNome}</span>}
        </div>
        {["PIX", "Transferência"].includes(forma) && (
          <Input label="Chave PIX / conta para depósito" value={reg.chavePix} onChange={(e) => mudar({ chavePix: e.target.value })} />
        )}
        <Input label="Observação" value={reg.observacao} onChange={(e) => mudar({ observacao: e.target.value })} />
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, color: COLORS.cinzaEscuro, cursor: "pointer" }}>
          <input type="checkbox" checked={reg.pago} style={{ width: 18, height: 18, accentColor: COLORS.verde }}
            onChange={(e) => mudar({ pago: e.target.checked, dataPagamento: e.target.checked ? reg.dataPagamento || hojeISO() : "" })} />
          Já está pago
        </label>
        {reg.pago && <Input label="Pago em" type="date" value={reg.dataPagamento} onChange={(e) => mudar({ dataPagamento: e.target.value })} />}
      </div>
      {erro && <div style={{ marginTop: 12 }}><Aviso>{erro}</Aviso></div>}
      {perguntandoApagar && (
        <div ref={perguntaRef} style={{ marginTop: 12 }}>
          <Aviso tom="atencao">
            <b>Este pagamento se repete ({repeticao.length} vezes). O que você quer apagar?</b>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
              <Btn variant="danger" onClick={() => apagarVarios([reg.id])}>Só este ({mesDe(inicial.vencimento)})</Btn>
              {proximosAbertos.length > 0 && proximosAbertos.length < outrosAbertos.length && (
                <Btn variant="danger" onClick={() => apagarVarios([reg.id, ...proximosAbertos.map((b) => b.id)])}>
                  Este e os próximos ({proximosAbertos.length + 1})
                </Btn>
              )}
              <Btn variant="danger" onClick={() => apagarVarios([reg.id, ...outrosAbertos.map((b) => b.id)])}>
                Todos os meses ({outrosAbertos.length + 1})
              </Btn>
              <Btn variant="secondary" onClick={() => setPerguntandoApagar(false)}>Não apagar</Btn>
            </div>
            {repeticao.some((b) => b.pago && b.id !== inicial.id) && (
              <div style={{ marginTop: 8, fontSize: 13 }}>Os meses que já foram pagos não são apagados.</div>
            )}
          </Aviso>
        </div>
      )}
      <div style={rodape}>
        {reg.id && podeRemover && <Btn variant="danger" icon="trash" onClick={apagar} style={{ marginRight: "auto" }}>Apagar</Btn>}
        {reg.id && !inicial.pago && <Btn variant="ghost" icon="check" onClick={() => aoPagar(inicial)}>Pagar</Btn>}
        <Btn variant="secondary" onClick={aoFechar}>Cancelar</Btn>
        <Btn onClick={salvar} disabled={enviando}>Salvar</Btn>
      </div>
    </Modal>
  );
}

// ─── Pagar: marca como pago e, se quiser, já lança a despesa ───────────────

function PagarBoleto({ boleto, dados, categorias, confirmar, aoFechar }) {
  const jaLancada = Boolean(boleto.despesaId && dados.despesas.some((d) => d.id === boleto.despesaId));
  const [dia, setDia] = useState(hojeISO());
  const [categoria, setCategoria] = useState(boleto.categoria || "Outros");
  const [lancar, setLancar] = useState(!jaLancada);
  const forma = formaDe(boleto);

  return (
    <Modal title={`Pagar (${forma})`} onClose={aoFechar}>
      <p style={{ margin: "0 0 14px", fontSize: 14, color: COLORS.cinzaEscuro, lineHeight: 1.5 }}>
        <b>{boleto.empresa}</b> — {brl(boleto.valor)}, vencimento {formatarData(boleto.vencimento)}
        {boleto.descricao ? ` · ${boleto.descricao}` : ""}
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <Input label="Pago em *" type="date" value={dia} onChange={(e) => setDia(e.target.value)} />
        <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 14, color: COLORS.cinzaEscuro, cursor: "pointer" }}>
          <input type="checkbox" checked={lancar} onChange={(e) => setLancar(e.target.checked)} style={{ width: 18, height: 18, marginTop: 1, accentColor: COLORS.verde }} />
          <span>{jaLancada ? "Lançar de novo em Despesas (já tem uma despesa deste pagamento)" : "Lançar também em Despesas (entra no resultado do mês)"}</span>
        </label>
        {lancar && (
          <Select label="Categoria da despesa" value={categoria} onChange={(e) => setCategoria(e.target.value)}
            options={[...new Set([...categorias, categoria])].map((c) => ({ value: c, label: c }))} />
        )}
        {!lancar && !jaLancada && (
          <Aviso tom="atencao">Sem lançar em Despesas, este pagamento não aparece no resultado (DRE). Deixe desmarcado só se a despesa já foi lançada em outro lugar (Compras, Combustível, Folha…).</Aviso>
        )}
      </div>
      <div style={rodape}>
        <Btn variant="secondary" onClick={aoFechar}>Cancelar</Btn>
        <Btn icon="check" disabled={!dia} onClick={() => { confirmar(boleto, { dia, categoria, lancar }); aoFechar(); }}>Confirmar pagamento</Btn>
      </div>
    </Modal>
  );
}

// ─── Lista de pagamentos (usada no calendário e na aba "Todos") ─────────────

function ListaPagamentos({ linhas, vazio, hojeIso, em7, abrir, pagar, ver }) {
  if (!linhas.length) return <div style={{ padding: "26px 12px", textAlign: "center", color: COLORS.cinza, fontSize: 14 }}>{vazio}</div>;
  return (
    <TabelaRolavel>
      <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 760 }}>
        <thead style={{ background: COLORS.cinzaClaro }}>
          <tr>{["Vencimento", "Empresa", "Descrição", "Forma", "Valor", "Situação", ""].map((h) => <th key={h} style={th}>{h}</th>)}</tr>
        </thead>
        <tbody>
          {linhas.map((b) => {
            const [tom, texto] = situacaoDoBoleto(b, hojeIso, em7);
            return (
              <tr key={b.id} style={{ borderTop: `1px solid ${COLORS.cinzaClaro}` }}>
                <td style={{ ...td, whiteSpace: "nowrap" }}>{formatarData(b.vencimento)}</td>
                <td style={{ ...td, fontWeight: 600 }}>{b.empresa}</td>
                <td style={td}>{b.descricao || "—"}</td>
                <td style={td}>{formaDe(b)}</td>
                <td style={{ ...td, fontWeight: 700, whiteSpace: "nowrap" }}>{brl(b.valor)}</td>
                <td style={td}><Selo tom={tom}>{texto}{b.pago && b.dataPagamento ? ` ${formatarData(b.dataPagamento)}` : ""}</Selo></td>
                <td style={td}>
                  <div style={{ display: "flex", gap: 6 }}>
                    {!b.pago && <Btn variant="ghost" icon="check" style={{ padding: "6px 12px", fontSize: 13 }} onClick={() => pagar(b)}>Pagar</Btn>}
                    {b.arquivoPath && (
                      <Btn variant="secondary" icon="olho" style={{ padding: "6px 12px", fontSize: 13 }} onClick={() => ver(b)}
                        title={b.arquivoNome || "Ver o boleto"}>Boleto</Btn>
                    )}
                    <Btn variant="secondary" icon="edit" style={{ padding: "6px 12px", fontSize: 13 }} onClick={() => abrir(b)}>Abrir</Btn>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr style={{ borderTop: `2px solid ${COLORS.cinzaClaro}` }}>
            <td style={{ ...td, fontWeight: 700 }} colSpan={4}>Total ({plural(linhas.length)})</td>
            <td style={{ ...td, fontWeight: 700, whiteSpace: "nowrap" }}>{brl(soma(linhas))}</td>
            <td style={td} colSpan={2} />
          </tr>
        </tfoot>
      </table>
    </TabelaRolavel>
  );
}

// ─── Calendário do mês ──────────────────────────────────────────────────────

function Calendario({ boletos, hojeIso, em7, abrir, pagar, ver }) {
  const mesDeHoje = { ano: Number(hojeIso.slice(0, 4)), mes: Number(hojeIso.slice(5, 7)) - 1 };
  const [mes, setMes] = useState(mesDeHoje);
  const [diaEscolhido, setDiaEscolhido] = useState(null);

  const andar = (n) => {
    setDiaEscolhido(null);
    setMes(({ ano, mes: m }) => {
      const d = new Date(ano, m + n, 1);
      return { ano: d.getFullYear(), mes: d.getMonth() };
    });
  };
  const irParaHoje = () => { setMes(mesDeHoje); setDiaEscolhido(hojeIso); };

  const prefixo = isoDoDia(mes.ano, mes.mes, 1).slice(0, 8);
  const doMes = useMemo(
    () => boletos.filter((b) => String(b.vencimento ?? "").startsWith(prefixo))
      .sort((a, b) => a.vencimento.localeCompare(b.vencimento) || (a.empresa ?? "").localeCompare(b.empresa ?? "")),
    [boletos, prefixo],
  );
  const porDia = useMemo(() => {
    const mapa = {};
    for (const b of doMes) (mapa[b.vencimento] ??= []).push(b);
    return mapa;
  }, [doMes]);

  const primeiroDiaSemana = new Date(mes.ano, mes.mes, 1).getDay();
  const diasNoMes = new Date(mes.ano, mes.mes + 1, 0).getDate();
  const casas = [
    ...Array.from({ length: primeiroDiaSemana }, () => null),
    ...Array.from({ length: diasNoMes }, (_, i) => isoDoDia(mes.ano, mes.mes, i + 1)),
  ];
  while (casas.length % 7) casas.push(null);

  const lista = diaEscolhido ? (porDia[diaEscolhido] ?? []) : doMes;
  const aPagar = doMes.filter((b) => !b.pago);
  const pagos = doMes.filter((b) => b.pago);
  const nomeMes = MESES[mes.mes].toLowerCase();
  const botaoSeta = { background: COLORS.cinzaClaro, border: "none", borderRadius: 8, width: 38, height: 38, cursor: "pointer", fontSize: 18, color: COLORS.cinzaEscuro };

  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 14, marginBottom: 16 }}>
        <StatCard icon="calendario" label={`A pagar em ${nomeMes}`} value={brl(soma(aPagar))} sub={plural(aPagar.length)} color={COLORS.laranjaEscuro} />
        <StatCard icon="check" label={`Pago em ${nomeMes}`} value={brl(soma(pagos))} sub={plural(pagos.length)} color={COLORS.verde} />
        <StatCard icon="financeiro" label="Total do mês" value={brl(soma(doMes))} sub={plural(doMes.length)} color={COLORS.azul} />
      </div>

      <Card style={{ padding: "clamp(12px, 3vw, 20px)", marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
          <button type="button" style={botaoSeta} onClick={() => andar(-1)} aria-label="Mês anterior">‹</button>
          <h2 style={{ margin: 0, fontSize: "clamp(15px, 4vw, 18px)", color: COLORS.cinzaEscuro, minWidth: 0, textAlign: "center", flex: "0 1 190px" }}>{MESES[mes.mes]} de {mes.ano}</h2>
          <button type="button" style={botaoSeta} onClick={() => andar(1)} aria-label="Próximo mês">›</button>
          <span style={{ flex: 1 }} />
          <Btn variant="secondary" onClick={irParaHoje}>Hoje</Btn>
        </div>

        <div className="cc-cal">
          {SEMANA.map((s) => <div key={s} className="cc-cal-semana">{s}</div>)}
          {casas.map((dia, i) => {
            if (!dia) return <div key={`v${i}`} className="cc-cal-dia vazio" />;
            const itens = porDia[dia] ?? [];
            const pior = itens.some((b) => situacaoDoBoleto(b, hojeIso, em7)[0] === "ruim") ? "ruim"
              : itens.some((b) => !b.pago) ? "aberto" : itens.length ? "ok" : "";
            return (
              <button key={dia} type="button"
                className={`cc-cal-dia ${dia === hojeIso ? "hoje" : ""} ${dia === diaEscolhido ? "escolhido" : ""} ${pior}`}
                onClick={() => setDiaEscolhido(dia === diaEscolhido ? null : dia)}>
                <span className="cc-cal-num">{Number(dia.slice(8))}</span>
                {itens.length > 0 && (
                  <>
                    <span className="cc-cal-itens">
                      {itens.slice(0, 3).map((b) => (
                        <span key={b.id} className={`cc-cal-item ${situacaoDoBoleto(b, hojeIso, em7)[0]}`}
                          onClick={(e) => { e.stopPropagation(); abrir(b); }} title={`${b.empresa} — ${brl(b.valor)}`}>
                          {b.empresa} <b>{brl(b.valor)}</b>
                        </span>
                      ))}
                      {itens.length > 3 && <span className="cc-cal-mais">+{itens.length - 3}</span>}
                    </span>
                    <span className="cc-cal-total">{compacto.format(soma(itens))}</span>
                  </>
                )}
              </button>
            );
          })}
        </div>
      </Card>

      <Card style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "16px 18px" }}>
          <h2 style={{ margin: 0, fontSize: 16, color: COLORS.cinzaEscuro }}>{diaEscolhido ? `Vencem em ${formatarData(diaEscolhido)}` : `Pagamentos de ${nomeMes}`}</h2>
          <span style={{ flex: 1 }} />
          {diaEscolhido && <Btn variant="secondary" onClick={() => setDiaEscolhido(null)}>Ver o mês todo</Btn>}
        </div>
        <ListaPagamentos linhas={lista} hojeIso={hojeIso} em7={em7} abrir={abrir} pagar={pagar} ver={ver}
          vazio={diaEscolhido ? "Nenhum pagamento vence neste dia." : "Nenhum pagamento neste mês. Use “Ler boleto” ou “Outro pagamento” para incluir."} />
      </Card>
    </>
  );
}

// ─── Todos os pagamentos ────────────────────────────────────────────────────

function Todos({ boletos, hojeIso, em7, abrir, pagar, ver }) {
  const [filtro, setFiltro] = useState("abertos");
  const [busca, setBusca] = useState("");
  const termo = busca.trim().toLowerCase();
  const linhas = boletos
    .filter((b) => (filtro === "abertos" ? !b.pago : filtro === "vencidos" ? !b.pago && b.vencimento < hojeIso : filtro === "pagos" ? b.pago : true))
    .filter((b) => !termo || `${b.empresa} ${b.descricao} ${b.categoria} ${formaDe(b)}`.toLowerCase().includes(termo))
    .sort((a, b) => (filtro === "pagos" ? -1 : 1) * String(a.vencimento ?? "").localeCompare(String(b.vencimento ?? "")));

  return (
    <Card style={{ padding: 0, overflow: "hidden" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "16px 18px" }}>
        <FiltroPills selecionado={filtro} aoSelecionar={setFiltro} opcoes={[
          { valor: "abertos", rotulo: "A pagar" }, { valor: "vencidos", rotulo: "Vencidos" },
          { valor: "pagos", rotulo: "Pagos" }, { valor: "todos", rotulo: "Todos" },
        ]} />
        <div style={{ flex: "1 1 200px", maxWidth: 320, marginLeft: "auto" }}>
          <Input placeholder="Buscar empresa ou descrição" value={busca} onChange={(e) => setBusca(e.target.value)} aria-label="Buscar" />
        </div>
      </div>
      <ListaPagamentos linhas={linhas} hojeIso={hojeIso} em7={em7} abrir={abrir} pagar={pagar} ver={ver} vazio="Nenhum pagamento aqui." />
    </Card>
  );
}

// ─── Boletos em PDF: vários de uma vez ─────────────────────────────────────

/**
 * Lê os PDFs escolhidos (cada um pode ter um ou mais boletos), mostra tudo
 * numa lista para conferir e lança de uma vez os marcados. O nome de quem
 * recebe não vem no código: digita-se na lista (conta de luz, água ou imposto
 * já lançada antes vem preenchida).
 */
function BoletosEmPdf({ arquivos, boletos, dados, lancarVarios, aoFechar }) {
  const [itens, setItens] = useState([]);
  const [lendo, setLendo] = useState(true);
  const [erro, setErro] = useState(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    let ativo = true;
    const lista = [];

    (async () => {
      // O .zip (o WhatsApp Web junta vários arquivos baixados num só) vira os PDFs de dentro.
      const { pdfs, problemas } = await abrirZips(arquivos);
      if (ativo && problemas.length) setItens((atual) => [...atual, ...problemas]);
      for (const arquivo of pdfs) {
        const novos = [];
        let achados = [];
        try {
          achados = await lerBoletosDoPdf(arquivo);
          if (!achados.length) {
            novos.push({ chave: `${arquivo.name}-nada`, arquivo: arquivo.name, erro: "Não achei o código do boleto neste arquivo. Use “Ler boleto” e digite os números." });
          }
        } catch (e) {
          novos.push({ chave: `${arquivo.name}-erro`, arquivo: arquivo.name, erro: `Não deu para ler: ${e.message}.` });
        }
        for (const { lido, pagina } of achados) {
          const linha = formatarLinha(lido.linha_digitavel);
          const digitos = soDigitos(linha);
          const naLista = [...lista, ...novos].find((i) => i.reg && soDigitos(i.reg.linhaDigitavel) === digitos);
          const repetido = naLista ? `está duas vezes nos arquivos escolhidos (também em ${naLista.arquivo}).` : boletoJaLancado(boletos, linha);
          novos.push({
            chave: `${arquivo.name}-${pagina}-${digitos}`,
            fonte: arquivo,
            arquivo: achados.length > 1 ? `${arquivo.name} (pág. ${pagina})` : arquivo.name,
            repetido,
            incluir: !repetido,
            reg: boletoNovo({
              ...empresaJaConhecida(boletos, lido),
              linhaDigitavel: linha, banco: lido.banco, valor: lido.valor ?? "", vencimento: lido.vencimento ?? "",
            }),
          });
        }
        lista.push(...novos);
        if (ativo) setItens((atual) => [...atual, ...novos]);
      }
      if (ativo) setLendo(false);
    })();

    return () => { ativo = false; };
    // Só na abertura: a lista de arquivos não muda com a janela aberta.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mudar = (chave, mudanca) => {
    setErro(null);
    setItens((atual) => atual.map((i) => (i.chave === chave ? { ...i, ...mudanca, reg: { ...i.reg, ...mudanca.reg } } : i)));
  };

  const marcados = itens.filter((i) => i.reg && i.incluir);
  const empresas = useMemo(() => [...new Set([
    ...boletos.map((b) => b.empresa), ...dados.fornecedores.map((f) => f.nome),
  ].filter(Boolean))].sort((a, b) => a.localeCompare(b)), [boletos, dados.fornecedores]);

  const lancar = async () => {
    // Confere todos antes: ou lança tudo, ou diz o que falta.
    const prontos = [];
    for (const item of marcados) {
      const { pronto, erro: e } = prepararBoleto(item.reg, [...boletos, ...prontos]);
      if (e) { setErro(`${item.arquivo}: ${e}`); return; }
      prontos.push(pronto);
    }
    // Guarda cada PDF uma vez só (um PDF com vários boletos serve a todos).
    setEnviando(true);
    const guardados = new Map();
    const falhas = [];
    for (const arquivo of new Set(marcados.map((i) => i.fonte).filter(Boolean))) {
      try {
        guardados.set(arquivo, await enviarArquivoBoleto(arquivo));
      } catch (e) {
        falhas.push(`${arquivo.name}: ${e.message ?? e}`);
      }
    }
    setEnviando(false);
    lancarVarios(prontos.map((pronto, n) => {
      const guardado = guardados.get(marcados[n].fonte);
      return guardado ? { ...pronto, arquivoPath: guardado.caminho, arquivoNome: guardado.nome } : pronto;
    }));
    if (falhas.length) {
      alert(`Os pagamentos foram lançados, mas o PDF não ficou guardado:\n\n${falhas.join("\n")}\n\nDá para anexar depois em “Abrir”.`);
    }
    aoFechar();
  };

  const lidos = itens.filter((i) => i.reg).length;
  const entrada = { border: `1.5px solid ${COLORS.cinzaClaro}`, borderRadius: 8, padding: "7px 10px", fontSize: 13, color: COLORS.cinzaEscuro, width: "100%", minWidth: 0 };

  return (
    <Modal title="Boletos em PDF" onClose={aoFechar}>
      <div className="cc-boletos-pdf">
        <p style={{ margin: "0 0 12px", fontSize: 13, color: COLORS.cinza, lineHeight: 1.5 }}>
          {lendo
            ? `Lendo os arquivos… ${lidos} ${lidos === 1 ? "boleto achado" : "boletos achados"} até agora.`
            : "Preencha a empresa e confira o valor e o vencimento de cada um. Os marcados entram na programação; repetido vem desmarcado."}
        </p>
        <datalist id="prog-pdf-empresas">{empresas.map((e) => <option key={e} value={e} />)}</datalist>
        <TabelaRolavel>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 820 }}>
            <thead style={{ background: COLORS.cinzaClaro }}>
              <tr>{["Lançar", "Arquivo", "Empresa", "Valor", "Vencimento", "Situação"].map((h) => <th key={h} style={th}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {itens.map((i) => (
                <tr key={i.chave} style={{ borderTop: `1px solid ${COLORS.cinzaClaro}`, verticalAlign: "top" }}>
                  <td style={td}>
                    {i.reg
                      ? <input type="checkbox" checked={i.incluir} onChange={(e) => mudar(i.chave, { incluir: e.target.checked })} aria-label="Lançar este boleto" style={{ width: 18, height: 18, accentColor: COLORS.verde }} />
                      : <Selo tom="ruim">Erro</Selo>}
                  </td>
                  <td style={{ ...td, fontSize: 12, color: COLORS.cinza, maxWidth: 180, overflowWrap: "anywhere" }}>{i.arquivo}</td>
                  {i.reg ? (
                    <>
                      <td style={{ ...td, minWidth: 200 }}>
                        <input style={entrada} list="prog-pdf-empresas" value={i.reg.empresa} placeholder="Quem recebe" aria-label="Empresa"
                          onChange={(e) => mudar(i.chave, { reg: { empresa: e.target.value } })} />
                      </td>
                      <td style={{ ...td, width: 130 }}>
                        <input style={{ ...entrada, textAlign: "right" }} type="number" step="0.01" min="0" value={i.reg.valor} aria-label="Valor"
                          onChange={(e) => mudar(i.chave, { reg: { valor: e.target.value } })} />
                      </td>
                      <td style={{ ...td, width: 160 }}>
                        <input style={entrada} type="date" value={i.reg.vencimento} aria-label="Vencimento"
                          onChange={(e) => mudar(i.chave, { reg: { vencimento: e.target.value } })} />
                      </td>
                      <td style={{ ...td, fontSize: 12, maxWidth: 240 }}>
                        {i.repetido ? <span style={{ color: "#856404" }}><b>Repetido:</b> {i.repetido}</span> : <Selo tom="ok">Novo</Selo>}
                      </td>
                    </>
                  ) : <td style={{ ...td, color: COLORS.vermelho }} colSpan={4}>{i.erro}</td>}
                </tr>
              ))}
              {!itens.length && <tr><td style={{ ...td, textAlign: "center", color: COLORS.cinza }} colSpan={6}>Lendo os arquivos…</td></tr>}
            </tbody>
          </table>
        </TabelaRolavel>
        {erro && <div style={{ marginTop: 12 }}><Aviso>{erro}</Aviso></div>}
        <div style={rodape}>
          <Btn variant="secondary" onClick={aoFechar}>Cancelar</Btn>
          <Btn icon="check" onClick={lancar} disabled={lendo || enviando || !marcados.length}>
            {enviando ? "Guardando os PDFs…" : `Lançar ${marcados.length} ${marcados.length === 1 ? "boleto" : "boletos"} (${brl(soma(marcados.map((i) => i.reg)))})`}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}

// ─── Tela ───────────────────────────────────────────────────────────────────

export default function ProgramacaoPagamentos({ dados, setDados, categorias, podeRemover }) {
  const boletos = useMemo(() => dados.boletos ?? [], [dados.boletos]);
  const [aba, setAba] = useState("calendario");
  const [lendo, setLendo] = useState(false);
  const [editando, setEditando] = useState(null);
  const [pagando, setPagando] = useState(null);
  const [pdfs, setPdfs] = useState(null);
  const [visor, setVisor] = useState(null);

  const hojeIso = hojeISO();
  const em7 = vencimentoDe(hojeIso, 7);
  const abertos = boletos.filter((b) => !b.pago);
  const vencidos = abertos.filter((b) => b.vencimento < hojeIso);
  const semana = abertos.filter((b) => b.vencimento >= hojeIso && b.vencimento <= em7);

  const gravar = (pronto) => setDados((d) => {
    const lista = d.boletos ?? [];
    return { ...d, boletos: lista.some((b) => b.id === pronto.id) ? lista.map((b) => (b.id === pronto.id ? pronto : b)) : [...lista, pronto] };
  });
  const lancarVarios = (prontos) => setDados((d) => ({ ...d, boletos: [...(d.boletos ?? []), ...prontos] }));
  const remover = (id) => setDados((d) => ({ ...d, boletos: (d.boletos ?? []).filter((b) => b.id !== id) }));

  /** Marca como pago e, se pedido, cria a despesa (a que entra no resultado). */
  const confirmarPagamento = (boleto, { dia, categoria, lancar }) => {
    const despesaId = lancar ? novoId() : boleto.despesaId;
    const forma = formaDe(boleto);
    setDados((d) => ({
      ...d,
      despesas: lancar
        ? [...d.despesas, {
            id: despesaId, data: dia, categoria,
            descricao: `${boleto.empresa}${boleto.descricao ? ` — ${boleto.descricao}` : ""} (${forma})`,
            valor: Number(boleto.valor) || 0, comprovantePath: "", comprovanteNome: "",
            criadoEm: new Date().toISOString(),
          }]
        : d.despesas,
      boletos: (d.boletos ?? []).map((b) => (b.id === boleto.id
        ? { ...b, pago: true, dataPagamento: dia, categoria: lancar ? categoria : b.categoria, despesaId: despesaId || "" }
        : b)),
    }));
  };

  const abrir = (b) => setEditando({ reg: { ...b } });

  /** Abre o PDF (ou a foto) do boleto na própria tela. */
  const ver = async (b) => {
    try {
      const url = await urlDoComprovante(b.arquivoPath);
      if (url) setVisor({ url, pdf: /\.pdf$/i.test(b.arquivoPath), nome: b.arquivoNome || `Boleto — ${b.empresa}` });
    } catch (e) {
      alert(`Não foi possível abrir o boleto: ${e.message ?? e}`);
    }
  };
  const novo = () => setEditando({ reg: boletoNovo({ formaPagamento: "PIX" }) });

  const aoLer = (lido) => {
    setLendo(false);
    const digitos = soDigitos(lido.linha_digitavel);
    const repetido = boletos.find((b) => soDigitos(b.linhaDigitavel) === digitos);
    if (repetido) {
      setEditando({ reg: { ...repetido }, aviso: ["ruim", `⚠️ Boleto repetido: este boleto já está na programação${repetido.pago ? " e já foi PAGO" : ""}. Abri o que já estava lançado — não lance de novo.`] });
      return;
    }
    const conhecida = empresaJaConhecida(boletos, lido);
    setEditando({
      reg: boletoNovo({
        ...conhecida,
        linhaDigitavel: formatarLinha(lido.linha_digitavel), banco: lido.banco,
        valor: lido.valor ?? "", vencimento: lido.vencimento ?? "",
      }),
      aviso: ["ok", `Boleto lido: ${lido.valor ? brl(lido.valor) : "sem valor no código"}${lido.vencimento ? `, vence ${formatarData(lido.vencimento)}` : " — digite o vencimento"}. `
        + (conhecida.empresa ? "Empresa repetida do último boleto igual; confira." : "Agora preencha a empresa.")],
    });
  };

  return (
    <div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
        <Btn icon="barras" onClick={() => setLendo(true)}>Ler boleto</Btn>
        <label style={estiloArquivo} title="Escolha um ou mais PDFs de boleto (ou o .zip baixado do WhatsApp): o código, o valor e o vencimento são lidos de cada um">
          <Icon name="anexo" size={16} color={COLORS.cinzaEscuro} /> Boletos em PDF
          <input type="file" accept="application/pdf,.pdf,application/zip,.zip" multiple hidden onChange={(e) => {
            const escolhidos = [...(e.target.files ?? [])];
            e.target.value = "";
            if (escolhidos.length) setPdfs(escolhidos);
          }} />
        </label>
        <Btn variant="secondary" icon="plus" onClick={novo}>Outro pagamento (PIX, transferência…)</Btn>
        <SininhoPagamentos />
        <ExportarSecao secao="programacao" dados={dados} arquivo="contas-a-pagar-cvc" titulo="Contas a pagar" />
      </div>

      {(vencidos.length > 0 || semana.length > 0) && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 14, marginBottom: 16 }}>
          {vencidos.length > 0 && <StatCard icon="alert" label="Vencidos sem pagar" value={brl(soma(vencidos))} sub={plural(vencidos.length)} color={COLORS.vermelho} />}
          {semana.length > 0 && <StatCard icon="calendario" label="Vencem nos próximos 7 dias" value={brl(soma(semana))} sub={plural(semana.length)} color={COLORS.laranjaEscuro} />}
        </div>
      )}

      <div style={{ marginBottom: 16 }}>
        <FiltroPills selecionado={aba} aoSelecionar={setAba} opcoes={[
          { valor: "calendario", rotulo: "Calendário" }, { valor: "todos", rotulo: "Todos os pagamentos" },
        ]} />
      </div>

      {aba === "calendario"
        ? <Calendario boletos={boletos} hojeIso={hojeIso} em7={em7} abrir={abrir} pagar={setPagando} ver={ver} />
        : <Todos boletos={boletos} hojeIso={hojeIso} em7={em7} abrir={abrir} pagar={setPagando} ver={ver} />}

      {lendo && <LeitorBoleto boletos={boletos} aoLer={aoLer} aoFechar={() => setLendo(false)} />}
      {editando && (
        <EditorBoleto key={editando.reg.id ?? "novo"} inicial={editando.reg} aviso={editando.aviso} dados={{ ...dados, boletos }}
          categorias={categorias} podeRemover={podeRemover} gravar={gravar} remover={remover} aoFechar={() => setEditando(null)}
          aoPagar={(b) => { setEditando(null); setPagando(b); }} ver={ver} />
      )}
      {pdfs && <BoletosEmPdf arquivos={pdfs} boletos={boletos} dados={dados} lancarVarios={lancarVarios} aoFechar={() => setPdfs(null)} />}
      {visor && <VisorComprovante url={visor.url} pdf={visor.pdf} nome={visor.nome} aoFechar={() => setVisor(null)} />}
      {pagando && <PagarBoleto boleto={pagando} dados={dados} categorias={categorias} confirmar={confirmarPagamento} aoFechar={() => setPagando(null)} />}
    </div>
  );
}
