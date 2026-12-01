import { useMemo, useState } from "react";

import { Btn, Card, FiltroPills, Icon, Input, Modal, Select, StatCard, TabelaRolavel } from "../components/ui";
import { formatarData, hojeISO, vencimentoDe } from "../lib/datas";
import { exportarXlsx } from "../lib/exportar";
import { CATEGORIAS_BEM, DIAS_AVISO, SITUACOES, ativo, manutencoesVencidas, numero, rotuloSituacao, somaValor, valorTotal } from "../lib/inventario";
import { novoId } from "../lib/mappers";
import { COLORS, brl } from "../lib/tema";

/**
 * Inventário — a lista de tudo que a distribuidora tem, igual ao inventário
 * de máquinas e veículos do sistema da fazenda: caminhões e carros, câmara
 * fria, balanças, empilhadeira e paleteiras, caixas plásticas e paletes,
 * computadores, móveis…
 *
 * Cada bem tem marca, modelo, ano, placa/série, onde está, quanto custou e a
 * data da próxima manutenção (revisão do caminhão, manutenção da câmara fria,
 * aferição da balança, recarga do extintor). Manutenção vencida aparece em
 * vermelho e com o número no menu.
 *
 * `valor` é o de CADA unidade: 200 caixas a R$ 35 = R$ 7.000 no total.
 * Bem vendido ou jogado fora fica como "Baixado" — sai da soma, mas continua
 * na lista para a história.
 *
 * Tabela «bens» — supabase/migracao-84-inventario-bens.sql.
 */

const qtd = (v) => numero(v).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
const plural = (n) => `${n} ${n === 1 ? "bem" : "bens"}`;

function situacaoManutencao(b, hojeIso, emAviso) {
  if (!b.proximaManutencao || !ativo(b)) return null;
  if (b.proximaManutencao < hojeIso) return ["ruim", `Vencida ${formatarData(b.proximaManutencao)}`];
  if (b.proximaManutencao === hojeIso) return ["ruim", "Vence hoje"];
  if (b.proximaManutencao <= emAviso) return ["atencao", `Vence ${formatarData(b.proximaManutencao)}`];
  return ["ok", formatarData(b.proximaManutencao)];
}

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

const th = { textAlign: "left", fontSize: 12, color: COLORS.cinza, padding: "12px 14px", fontWeight: 600, textTransform: "uppercase", letterSpacing: 0.5, whiteSpace: "nowrap" };
const td = { padding: "11px 14px", fontSize: 14, color: COLORS.cinzaEscuro, verticalAlign: "middle" };
const grade = { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 12, marginBottom: 12 };

const bemNovo = () => ({
  nome: "", categoria: CATEGORIAS_BEM[0], quantidade: 1, marca: "", modelo: "", ano: "", identificacao: "",
  local: "", dataAquisicao: "", valor: "", situacao: "em_uso", proximaManutencao: "", observacao: "",
});

// ─── Formulário ─────────────────────────────────────────────────────────────

function EditorBem({ inicial, locais, podeRemover, gravar, remover, aoFechar }) {
  const [reg, setReg] = useState(inicial);
  const [erro, setErro] = useState("");
  const muda = (campo) => (e) => setReg((r) => ({ ...r, [campo]: e.target.value }));
  const total = valorTotal(reg);

  const salvar = () => {
    if (!reg.nome.trim()) { setErro("Escreva o nome do bem."); return; }
    if (numero(reg.quantidade) <= 0) { setErro("A quantidade precisa ser maior que zero."); return; }
    if (reg.ano !== "" && (numero(reg.ano) < 1900 || numero(reg.ano) > 2100)) { setErro("Ano inválido."); return; }
    gravar({
      ...reg,
      id: reg.id || novoId(),
      nome: reg.nome.trim(),
      local: reg.local.trim(),
      quantidade: numero(reg.quantidade) || 1,
      valor: numero(reg.valor),
      ano: reg.ano === "" ? "" : Math.trunc(numero(reg.ano)),
      criadoEm: reg.criadoEm ?? new Date().toISOString(),
    });
    aoFechar();
  };

  const apagar = () => {
    if (!window.confirm(`Apagar "${reg.nome}" do inventário?\n\nSe o bem foi vendido ou jogado fora, prefira mudar a situação para "Baixado": ele sai da soma, mas fica na história.`)) return;
    remover(reg.id);
    aoFechar();
  };

  return (
    <Modal title={reg.id ? "Editar bem" : "Novo bem"} onClose={aoFechar}>
      <div style={{ ...grade, gridTemplateColumns: "1fr" }}>
        <Input label="Nome / identificação *" value={reg.nome} onChange={muda("nome")} placeholder="Ex.: Caminhão baú 3/4, Balança Toledo 300 kg" autoFocus />
      </div>
      <div style={grade}>
        <Select label="Categoria" value={reg.categoria} onChange={muda("categoria")}
          options={[...CATEGORIAS_BEM, ...(reg.categoria && !CATEGORIAS_BEM.includes(reg.categoria) ? [reg.categoria] : [])].map((c) => ({ value: c, label: c }))} />
        <Select label="Situação" value={reg.situacao} onChange={muda("situacao")} options={SITUACOES} />
        <Input label="Marca" value={reg.marca} onChange={muda("marca")} />
        <Input label="Modelo" value={reg.modelo} onChange={muda("modelo")} />
        <Input label="Ano" type="number" inputMode="numeric" value={reg.ano} onChange={muda("ano")} />
        <Input label="Placa / nº de série / patrimônio" value={reg.identificacao} onChange={muda("identificacao")} />
        <Input label="Onde está" value={reg.local} onChange={muda("local")} list="inventario-locais" placeholder="Ex.: CD, depósito, escritório" />
        <Input label="Data da compra" type="date" value={reg.dataAquisicao} onChange={muda("dataAquisicao")} />
        <Input label="Quantidade" type="number" inputMode="decimal" min="0" step="any" value={reg.quantidade} onChange={muda("quantidade")} />
        <Input label="Valor de cada (R$)" type="number" inputMode="decimal" min="0" step="0.01" value={reg.valor} onChange={muda("valor")} />
        <Input label="Próxima manutenção" type="date" value={reg.proximaManutencao} onChange={muda("proximaManutencao")}
          title="Revisão do caminhão, manutenção da câmara fria, aferição da balança, recarga do extintor…" />
      </div>
      <datalist id="inventario-locais">{locais.map((l) => <option key={l} value={l} />)}</datalist>
      {numero(reg.quantidade) > 1 && numero(reg.valor) > 0 && (
        <div style={{ fontSize: 13, color: COLORS.cinza, marginBottom: 12 }}>
          Total: {qtd(reg.quantidade)} × {brl(numero(reg.valor))} = <b style={{ color: COLORS.cinzaEscuro }}>{brl(total)}</b>
        </div>
      )}
      <div style={{ display: "flex", flexDirection: "column", gap: 5, marginBottom: 14 }}>
        <label htmlFor="inventario-obs" style={{ fontSize: 13, fontWeight: 600, color: COLORS.cinzaEscuro }}>Observação</label>
        <textarea id="inventario-obs" rows={3} value={reg.observacao} onChange={muda("observacao")}
          style={{ border: `1.5px solid ${COLORS.cinzaClaro}`, borderRadius: 8, padding: "9px 13px", fontSize: 14, fontFamily: "inherit", resize: "vertical" }} />
      </div>
      {erro && <div role="alert" style={{ background: TONS.ruim.bg, color: TONS.ruim.cor, borderRadius: 8, padding: "9px 12px", fontSize: 13, marginBottom: 12 }}>{erro}</div>}
      <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", flexWrap: "wrap" }}>
        {reg.id && podeRemover && <Btn variant="danger" icon="trash" onClick={apagar} style={{ marginRight: "auto" }}>Apagar</Btn>}
        <Btn variant="secondary" onClick={aoFechar}>Cancelar</Btn>
        <Btn icon="check" onClick={salvar}>Salvar</Btn>
      </div>
    </Modal>
  );
}

// ─── Tela ───────────────────────────────────────────────────────────────────

export default function Inventario({ dados, setDados, podeRemover }) {
  const bens = useMemo(() => dados.bens ?? [], [dados.bens]);
  const [editando, setEditando] = useState(null);
  const [filtro, setFiltro] = useState("ativos");
  const [categoria, setCategoria] = useState("");
  const [busca, setBusca] = useState("");

  const hojeIso = hojeISO();
  const emAviso = vencimentoDe(hojeIso, DIAS_AVISO);

  const ativos = bens.filter(ativo);
  const vencidas = manutencoesVencidas(bens, hojeIso);
  const logo = ativos.filter((b) => b.proximaManutencao > hojeIso && b.proximaManutencao <= emAviso);
  const locais = useMemo(() => [...new Set(bens.map((b) => b.local).filter(Boolean))].sort((a, b) => a.localeCompare(b, "pt-BR")), [bens]);
  const categorias = useMemo(() => [...new Set([...CATEGORIAS_BEM, ...bens.map((b) => b.categoria).filter(Boolean)])], [bens]);

  const termo = busca.trim().toLowerCase();
  const linhas = bens
    .filter((b) => (filtro === "ativos" ? ativo(b) : filtro === "manutencao" ? ativo(b) && b.proximaManutencao && b.proximaManutencao <= emAviso : filtro === "baixados" ? !ativo(b) : true))
    .filter((b) => !categoria || b.categoria === categoria)
    .filter((b) => !termo || `${b.nome} ${b.categoria} ${b.marca} ${b.modelo} ${b.identificacao} ${b.local} ${b.observacao}`.toLowerCase().includes(termo))
    .sort((a, b) => String(a.categoria).localeCompare(String(b.categoria), "pt-BR") || a.nome.localeCompare(b.nome, "pt-BR", { numeric: true }));

  const gravar = (pronto) => setDados((d) => {
    const lista = d.bens ?? [];
    return { ...d, bens: lista.some((b) => b.id === pronto.id) ? lista.map((b) => (b.id === pronto.id ? pronto : b)) : [...lista, pronto] };
  });
  const remover = (id) => setDados((d) => ({ ...d, bens: (d.bens ?? []).filter((b) => b.id !== id) }));

  const planilha = () => exportarXlsx(`inventario-cvc-${hojeIso}`, [{
    nome: "Inventário",
    colunas: [
      { chave: "nome", rotulo: "Bem" }, { chave: "categoria", rotulo: "Categoria" }, { chave: "quantidade", rotulo: "Quantidade" },
      { chave: "marca", rotulo: "Marca" }, { chave: "modelo", rotulo: "Modelo" }, { chave: "ano", rotulo: "Ano" },
      { chave: "identificacao", rotulo: "Placa / série / patrimônio" }, { chave: "local", rotulo: "Onde está" },
      { chave: "dataAquisicao", rotulo: "Data da compra" }, { chave: "valor", rotulo: "Valor de cada (R$)" },
      { chave: "total", rotulo: "Valor total (R$)" }, { chave: "situacao", rotulo: "Situação" },
      { chave: "proximaManutencao", rotulo: "Próxima manutenção" }, { chave: "observacao", rotulo: "Observação" },
    ],
    linhas: linhas.map((b) => ({
      ...b, total: valorTotal(b), situacao: rotuloSituacao(b.situacao),
      dataAquisicao: formatarData(b.dataAquisicao), proximaManutencao: formatarData(b.proximaManutencao),
    })),
  }]);

  return (
    <div>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
        <Btn icon="plus" onClick={() => setEditando(bemNovo())}>Novo bem</Btn>
        <Btn variant="secondary" icon="folha" onClick={planilha} disabled={!linhas.length}>Planilha</Btn>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 14, marginBottom: 16 }}>
        <StatCard icon="predio" label="Valor dos bens" value={brl(somaValor(ativos))} sub={`${plural(ativos.length)} em uso, parados ou no conserto`} color={COLORS.verde} />
        {vencidas.length > 0 && <StatCard icon="alert" label="Manutenção vencida" value={vencidas.length} sub={vencidas.slice(0, 3).map((b) => b.nome).join(", ")} color={COLORS.vermelho} />}
        {logo.length > 0 && <StatCard icon="calendario" label={`Manutenção nos próximos ${DIAS_AVISO} dias`} value={logo.length} sub={logo.slice(0, 3).map((b) => b.nome).join(", ")} color={COLORS.laranjaEscuro} />}
      </div>

      <Card style={{ padding: 0, overflow: "hidden" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "16px 18px" }}>
          <FiltroPills selecionado={filtro} aoSelecionar={setFiltro} opcoes={[
            { valor: "ativos", rotulo: "Em uso" }, { valor: "manutencao", rotulo: "Manutenção" },
            { valor: "baixados", rotulo: "Baixados" }, { valor: "todos", rotulo: "Todos" },
          ]} />
          <div style={{ flex: "1 1 180px", maxWidth: 240 }}>
            <Select aria-label="Categoria" value={categoria} onChange={(e) => setCategoria(e.target.value)}
              options={[{ value: "", label: "Todas as categorias" }, ...categorias.map((c) => ({ value: c, label: c }))]} />
          </div>
          <div style={{ flex: "1 1 200px", maxWidth: 320, marginLeft: "auto" }}>
            <Input placeholder="Buscar nome, marca, placa, local…" value={busca} onChange={(e) => setBusca(e.target.value)} aria-label="Buscar" />
          </div>
        </div>

        {!linhas.length ? (
          <div style={{ padding: "26px 12px", textAlign: "center", color: COLORS.cinza, fontSize: 14 }}>
            {bens.length ? "Nenhum bem aqui." : "Nenhum bem cadastrado ainda. Toque em “Novo bem” para começar: caminhões, câmara fria, balanças, caixas…"}
          </div>
        ) : (
          <TabelaRolavel>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 860 }}>
              <thead style={{ background: COLORS.cinzaClaro }}>
                <tr>{["Bem", "Categoria", "Marca / modelo", "Placa / série", "Onde está", "Qtd.", "Valor", "Manutenção", ""].map((h) => <th key={h} style={th}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {linhas.map((b) => {
                  const manut = situacaoManutencao(b, hojeIso, emAviso);
                  return (
                    <tr key={b.id} style={{ borderTop: `1px solid ${COLORS.cinzaClaro}`, opacity: ativo(b) ? 1 : 0.6 }}>
                      <td style={td}>
                        <div style={{ fontWeight: 600 }}>{b.nome}</div>
                        {b.situacao !== "em_uso" && <div style={{ marginTop: 3 }}><Selo tom={b.situacao === "conserto" ? "atencao" : "neutro"}>{rotuloSituacao(b.situacao)}</Selo></div>}
                      </td>
                      <td style={td}>{b.categoria || "—"}</td>
                      <td style={td}>{[b.marca, b.modelo, b.ano].filter(Boolean).join(" · ") || "—"}</td>
                      <td style={td}>{b.identificacao || "—"}</td>
                      <td style={td}>{b.local || "—"}</td>
                      <td style={{ ...td, whiteSpace: "nowrap" }}>{qtd(b.quantidade || 1)}</td>
                      <td style={{ ...td, fontWeight: 700, whiteSpace: "nowrap" }}>{valorTotal(b) ? brl(valorTotal(b)) : "—"}</td>
                      <td style={td}>{manut ? <Selo tom={manut[0]}>{manut[1]}</Selo> : "—"}</td>
                      <td style={td}>
                        <Btn variant="secondary" icon="edit" style={{ padding: "6px 12px", fontSize: 13 }} onClick={() => setEditando({ ...b })}>Abrir</Btn>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr style={{ borderTop: `2px solid ${COLORS.cinzaClaro}` }}>
                  <td style={{ ...td, fontWeight: 700 }} colSpan={6}>Total ({plural(linhas.length)})</td>
                  <td style={{ ...td, fontWeight: 700, whiteSpace: "nowrap" }}>{brl(somaValor(linhas))}</td>
                  <td style={td} colSpan={2} />
                </tr>
              </tfoot>
            </table>
          </TabelaRolavel>
        )}
      </Card>

      <p style={{ fontSize: 12, color: COLORS.cinza, marginTop: 10, display: "flex", gap: 6, alignItems: "flex-start" }}>
        <Icon name="alert" size={14} color={COLORS.cinza} />
        O valor é o de compra (de cada unidade × quantidade). Bem vendido ou descartado: mude a situação para &quot;Baixado&quot; — sai da soma, mas fica na história.
      </p>

      {editando && (
        <EditorBem key={editando.id ?? "novo"} inicial={editando} locais={locais} podeRemover={podeRemover}
          gravar={gravar} remover={remover} aoFechar={() => setEditando(null)} />
      )}
    </div>
  );
}
