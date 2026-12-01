import { useMemo, useState } from "react";

import { Card, FiltroPills, Input, Select } from "../components/ui";
import {
  EMPRESA_PADRAO, PERIODOS, custoPorFruta, dreDoRecorte, filtrarItens, intervaloDoPeriodo,
  itensVendidos, pct, rotuloIntervalo,
} from "../lib/analise";
import { margemDoPreco, precoParaMargem } from "../lib/margem";
import { COLORS, brl } from "../lib/tema";

/**
 * Calculadora de margem — quanto cobrar o quilo de um produto para ficar com
 * a margem de lucro que se quer.
 *
 * Os dois custos do quilo podem vir do sistema ou ser digitados:
 *   - mercadoria: o custo médio de compra da fruta do produto no período
 *     (Compras, ponderado pelo peso); sem compra no período, todo o histórico;
 *   - operação: despesas, combustível e folha da CVC no período ÷
 *     quilos que ela vendeu — o mesmo custo da operação por kg do Painel, com
 *     as mesmas categorias de despesa fora do resultado.
 * A conta em si fica em src/lib/margem.js.
 */

const ORIGENS = [
  { valor: "sistema", rotulo: "Do sistema" },
  { valor: "manual", rotulo: "Manual" },
];

const MARGENS_REFERENCIA = [10, 15, 20, 25, 30, 35];

const numero = (v) => {
  const n = Number(String(v ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};
const brl4 = (v) => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 2, maximumFractionDigits: 4 });

/** Um custo do quilo com a escolha "do sistema" ou "manual". */
function CampoCusto({ titulo, origem, setOrigem, valorSistema, explicacao, manual, setManual }) {
  const trocar = (o) => {
    // Ao passar para manual, começa do número do sistema — é só ajustar.
    if (o === "manual" && manual === "") setManual(valorSistema > 0 ? valorSistema.toFixed(4) : "");
    setOrigem(o);
  };
  return (
    <Card style={{ padding: 18, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontWeight: 700, color: COLORS.cinzaEscuro }}>{titulo}</div>
      <FiltroPills opcoes={ORIGENS} selecionado={origem} aoSelecionar={trocar} />
      {origem === "sistema" ? (
        <div>
          <div style={{ fontSize: 24, fontWeight: 700, color: COLORS.cinzaEscuro }}>{brl4(valorSistema)} <span style={{ fontSize: 14, fontWeight: 400, color: COLORS.cinza }}>/ kg</span></div>
          <div style={{ fontSize: 12, color: COLORS.cinza, marginTop: 4 }}>{explicacao}</div>
        </div>
      ) : (
        <div>
          <Input label="R$ por kg" type="number" min="0" step="0.0001" inputMode="decimal" value={manual} onChange={(e) => setManual(e.target.value)} />
          <div style={{ fontSize: 12, color: COLORS.cinza, marginTop: 4 }}>No sistema: {brl4(valorSistema)} / kg</div>
        </div>
      )}
    </Card>
  );
}

export default function CalculadoraMargem({ dados, despesasFora = [] }) {
  const produtos = useMemo(
    () => [...dados.produtos].sort((a, b) => String(a.nome).localeCompare(String(b.nome), "pt-BR")),
    [dados.produtos],
  );
  const [produtoId, setProdutoId] = useState(() => produtos[0]?.id ?? "");
  const [periodo, setPeriodo] = useState("30d");
  const [margem, setMargem] = useState("20");
  const [taxas, setTaxas] = useState("0");
  const [origemMerc, setOrigemMerc] = useState("sistema");
  const [origemOper, setOrigemOper] = useState("sistema");
  const [manualMerc, setManualMerc] = useState("");
  const [manualOper, setManualOper] = useState("");

  const produto = produtos.find((p) => p.id === produtoId) ?? null;
  const intervalo = useMemo(() => intervaloDoPeriodo(periodo), [periodo]);

  // O que o sistema sabe do produto no período.
  const sistema = useMemo(() => {
    if (!produto) return null;
    const recorte = dreDoRecorte(dados, { fruta: produto.fruta, despesasFora }, intervalo, "ano");
    let mercadoria = recorte.total.kgComprado > 0 ? recorte.total.custoMedio : null;
    let mercadoriaNota = `Compras de ${produto.fruta} em ${rotuloIntervalo(intervalo)} (${recorte.total.kgComprado.toLocaleString("pt-BR", { maximumFractionDigits: 0 })} kg).`;
    if (mercadoria == null) {
      mercadoria = custoPorFruta(dados.compras).get(produto.fruta) ?? 0;
      mercadoriaNota = mercadoria > 0
        ? `Sem compra de ${produto.fruta} no período: média de todo o histórico.`
        : `Nenhuma compra de ${produto.fruta} registrada — informe manualmente.`;
    }
    // Despesas, combustível e folha são da CVC: produto de outra
    // empresa não carrega o custo da operação (mesma regra do Painel).
    const daCasa = (produto.empresa ?? EMPRESA_PADRAO) === EMPRESA_PADRAO;
    const operacao = daCasa ? recorte.custoOperacaoKg : 0;
    const operacaoNota = daCasa
      ? `Despesas, combustível e folha ÷ kg vendidos em ${rotuloIntervalo(intervalo)}${despesasFora.length ? ` (sem ${despesasFora.join(", ")})` : ""}.`
      : "Produto de outra empresa: as despesas são da CVC.";

    // Preço praticado hoje: receita ÷ kg vendidos do produto no período.
    let receita = 0, kgVendido = 0;
    for (const i of filtrarItens(itensVendidos(dados), { produto: produto.id }, intervalo)) {
      receita += i.receita;
      kgVendido += i.kg;
    }
    return { mercadoria, mercadoriaNota, operacao, operacaoNota, precoAtual: kgVendido > 0 ? receita / kgVendido : null, kgVendido };
  }, [dados, produto, intervalo, despesasFora]);

  const custoMercadoriaKg = origemMerc === "manual" ? numero(manualMerc) : sistema?.mercadoria ?? 0;
  const custoOperacionalKg = origemOper === "manual" ? numero(manualOper) : sistema?.operacao ?? 0;
  const custos = { custoMercadoriaKg, custoOperacionalKg, taxasPct: taxas };
  const resultado = precoParaMargem({ ...custos, margemPct: margem });
  const margemAtual = sistema?.precoAtual ? margemDoPreco({ ...custos, precoKg: sistema.precoAtual }) : null;
  const kgPorUnidade = produto?.unidadeVenda === "saco" && produto.kgPorUnidade > 1 ? produto.kgPorUnidade : null;

  if (!produtos.length) {
    return <Card><div style={{ color: COLORS.cinza }}>Cadastre um produto para usar a calculadora.</div></Card>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18, maxWidth: 1000 }}>
      <div>
        <h2 style={{ margin: 0, color: COLORS.cinzaEscuro }}>Calculadora de margem</h2>
        <div style={{ color: COLORS.cinza, fontSize: 14, marginTop: 4 }}>
          Informe a margem de lucro desejada e veja quanto deve custar o quilo do produto.
        </div>
      </div>

      <Card style={{ padding: 18 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 14 }}>
          <Select label="Produto" value={produtoId} onChange={(e) => setProdutoId(e.target.value)}
            options={produtos.map((p) => ({ value: p.id, label: `${p.nome} · ${p.fruta}` }))} />
          <Select label="Custos do sistema de" value={periodo} onChange={(e) => setPeriodo(e.target.value)}
            options={PERIODOS.filter((p) => p.value !== "personalizado").map((p) => ({ value: p.value, label: p.label }))} />
          <Input label="Margem de lucro desejada (%)" type="number" step="0.1" inputMode="decimal" value={margem} onChange={(e) => setMargem(e.target.value)} />
          <Input label="Taxas e impostos sobre a venda (%)" type="number" min="0" step="0.1" inputMode="decimal" value={taxas} onChange={(e) => setTaxas(e.target.value)} />
        </div>
      </Card>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 14 }}>
        <CampoCusto titulo="Custo da mercadoria" origem={origemMerc} setOrigem={setOrigemMerc}
          valorSistema={sistema?.mercadoria ?? 0} explicacao={sistema?.mercadoriaNota}
          manual={manualMerc} setManual={setManualMerc} />
        <CampoCusto titulo="Custo operacional" origem={origemOper} setOrigem={setOrigemOper}
          valorSistema={sistema?.operacao ?? 0} explicacao={sistema?.operacaoNota}
          manual={manualOper} setManual={setManualOper} />
      </div>

      <Card style={{ padding: 22, borderLeft: `5px solid ${COLORS.verde}` }}>
        {resultado && resultado.custoKg <= 0 ? (
          <div style={{ color: COLORS.cinza }}>
            Sem custo para calcular: informe o custo da mercadoria (e o operacional) em <strong>Manual</strong>.
          </div>
        ) : resultado ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div>
              <div style={{ color: COLORS.cinza, fontSize: 13 }}>Preço de venda para {pct(numero(margem))} de margem</div>
              <div style={{ fontSize: 38, fontWeight: 800, color: COLORS.verde, lineHeight: 1.15 }}>
                {brl(resultado.precoKg)} <span style={{ fontSize: 16, fontWeight: 500, color: COLORS.cinza }}>/ kg</span>
              </div>
              {kgPorUnidade && (
                <div style={{ fontSize: 15, color: COLORS.cinzaEscuro, marginTop: 2 }}>
                  {brl(resultado.precoKg * kgPorUnidade)} o saco de {kgPorUnidade.toLocaleString("pt-BR")} kg
                </div>
              )}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12, fontSize: 14 }}>
              <Linha rotulo="Custo total / kg" valor={brl4(resultado.custoKg)} />
              {numero(taxas) > 0 && <Linha rotulo="Taxas / kg" valor={brl4(resultado.taxasKg)} />}
              <Linha rotulo="Lucro / kg" valor={brl4(resultado.lucroKg)} cor={resultado.lucroKg < 0 ? COLORS.vermelho : COLORS.verde} />
              {resultado.markupPct != null && <Linha rotulo="Acima do custo (markup)" valor={pct(resultado.markupPct)} />}
            </div>
            {sistema?.precoAtual != null && (
              <div style={{ background: COLORS.cinzaClaro, borderRadius: 10, padding: "10px 14px", fontSize: 13, color: COLORS.cinzaEscuro }}>
                Hoje o produto sai em média a <strong>{brl(sistema.precoAtual)} / kg</strong> ({rotuloIntervalo(intervalo)}),
                o que dá <strong style={{ color: margemAtual < numero(margem) ? COLORS.vermelho : COLORS.verde }}>{pct(margemAtual)}</strong> de margem com estes custos
                {sistema.precoAtual < resultado.precoKg
                  ? <> — faltam <strong>{brl(resultado.precoKg - sistema.precoAtual)}</strong> por kg.</>
                  : "."}
              </div>
            )}
          </div>
        ) : (
          <div style={{ color: COLORS.vermelho, fontWeight: 600 }}>
            Margem + taxas chegam a 100% ou mais — nenhum preço dá essa margem.
          </div>
        )}
      </Card>

      <Card style={{ padding: 18 }}>
        <div style={{ fontWeight: 700, color: COLORS.cinzaEscuro, marginBottom: 10 }}>Outras margens, com os mesmos custos</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 10 }}>
          {MARGENS_REFERENCIA.map((m) => {
            const r = precoParaMargem({ ...custos, margemPct: m });
            return (
              <button key={m} type="button" onClick={() => setMargem(String(m))}
                style={{ border: `1.5px solid ${numero(margem) === m ? COLORS.verde : COLORS.cinzaClaro}`, background: COLORS.branco, borderRadius: 10, padding: "10px 12px", textAlign: "left", cursor: "pointer" }}>
                <div style={{ fontSize: 12, color: COLORS.cinza }}>{m}% de margem</div>
                <div style={{ fontSize: 17, fontWeight: 700, color: COLORS.cinzaEscuro }}>{r ? brl(r.precoKg) : "—"}</div>
                {r && kgPorUnidade && <div style={{ fontSize: 12, color: COLORS.cinza }}>{brl(r.precoKg * kgPorUnidade)} o saco</div>}
              </button>
            );
          })}
        </div>
        <div style={{ fontSize: 12, color: COLORS.cinza, marginTop: 10 }}>
          Margem é o lucro sobre o preço de venda (a mesma do Painel): preço = custo ÷ (1 − margem − taxas).
        </div>
      </Card>
    </div>
  );
}

const Linha = ({ rotulo, valor, cor = COLORS.cinzaEscuro }) => (
  <div>
    <div style={{ color: COLORS.cinza, fontSize: 12 }}>{rotulo}</div>
    <div style={{ fontWeight: 700, color: cor }}>{valor}</div>
  </div>
);
