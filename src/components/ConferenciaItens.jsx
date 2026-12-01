import { Input, Select } from "./ui";
import {
  avisosDaConferencia, fatorDeConversao, grupoDaUnidade, manterDoFornecedor, paraNumero, precisaConverter, problemasDaConferencia,
  sugerirCfopEntrada, sugerirConversao, unidadeDoProduto, unidadeLimpa,
} from "../lib/conferenciaEntrada";
import { COLORS, brl } from "../lib/tema";

/**
 * Conferência item a item de uma nota de entrada: o que veio do fornecedor
 * (código, NCM, CFOP, CST) ao lado do que vai na escrituração — produto do
 * cadastro, CFOP de entrada e CST — e, quando o fornecedor fatura em outra
 * unidade (caixa × quilo), a quantidade convertida para a unidade do nosso
 * produto. `contexto` ({ emitenteCnpj, notasEntrada }) traz as notas
 * anteriores, de onde sai a conversão já usada com o mesmo fornecedor.
 * Ver lib/conferenciaEntrada.js.
 */
const qtd = (n) => paraNumero(n).toLocaleString("pt-BR", { maximumFractionDigits: 4 });

const atalho = { background: "none", border: "none", color: COLORS.verde, fontWeight: 600, cursor: "pointer", padding: 0, fontSize: 12.5 };

/** A quantidade na unidade de venda do produto ("" se não dá para calcular). */
function fatorDeConversaoPara(item, produto, contexto) {
  const fator = fatorDeConversao(item, produto, contexto);
  return fator > 0 ? Number((paraNumero(item.quantidade) * fator).toFixed(4)) : "";
}

const ConferenciaItens = ({ itens, setItens, produtos, tipo, contexto }) => {
  const porId = new Map(produtos.map((p) => [p.id, p]));
  const problemas = problemasDaConferencia(itens, produtos);
  const avisos = avisosDaConferencia(itens, produtos);
  const ativos = produtos.filter((p) => p.status !== "inativo").sort((a, b) => a.nome.localeCompare(b.nome));
  const mudar = (k, campos) => setItens((lista) => lista.map((i, j) => (j === k ? { ...i, ...campos } : i)));

  /** O mesmo CFOP para todos os itens (o caso comum: nota toda de 5102 → 1102). */
  const cfops = [...new Set(itens.map((i) => i.cfopEntrada))];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
        <strong style={{ fontSize: 14, color: COLORS.cinzaEscuro }}>Conferência dos itens ({itens.length})</strong>
        {itens.length > 1 && cfops.length > 1 && (
          <button type="button" onClick={() => setItens((l) => l.map((i) => ({ ...i, cfopEntrada: itens[0].cfopEntrada, cfopManual: true })))}
            style={{ background: "none", border: "none", color: COLORS.verde, fontWeight: 600, fontSize: 12.5, cursor: "pointer", padding: 0 }}>
            Usar o CFOP {itens[0].cfopEntrada} em todos
          </button>
        )}
      </div>

      {itens.map((i, k) => {
        const erros = problemas[k];
        const alertas = avisos[k];
        const sugerido = sugerirCfopEntrada(i.cfop, tipo);
        const produto = i.produtoProprioId ? porId.get(i.produtoProprioId) : null;
        // O quadro aparece sempre que a sigla do fornecedor não é a do produto —
        // inclusive KG1 × KG, que é o mesmo quilo mas outra sigla na escrituração.
        const converte = !!produto && (precisaConverter(i, produto) || unidadeLimpa(i.unidade) !== unidadeDoProduto(produto)
          || unidadeLimpa(i.unidadeEntrada) !== unidadeDoProduto(produto));
        const convertida = paraNumero(i.quantidadeEntrada);
        const daVenda = unidadeDoProduto(produto);
        const sugestao = converte ? paraNumero(fatorDeConversaoPara(i, produto, contexto)) : 0;
        const mantida = !!i.unidadeEntrada && unidadeLimpa(i.unidadeEntrada) === unidadeLimpa(i.unidade) && convertida === paraNumero(i.quantidade);
        return (
          <div key={`${i.numero}-${i.codigo}`} style={{
            border: `1.5px solid ${erros.length ? COLORS.vermelho : COLORS.cinzaClaro}`, borderRadius: 10,
            padding: "10px 12px", display: "flex", flexDirection: "column", gap: 8,
          }}>
            <div style={{ fontSize: 13, color: COLORS.cinzaEscuro, lineHeight: 1.5 }}>
              <b>{i.numero}. {i.descricao}</b>
              <div style={{ fontSize: 12, color: COLORS.cinza }}>
                {i.quantidade} {i.unidade} × {brl(i.valorUnitario)} = <b>{brl(i.total)}</b>
                {" · "}Fornecedor: cód. {i.codigo || "—"} · NCM {i.ncm || "—"} · CFOP {i.cfop || "—"}
                {i.csosn ? ` · CSOSN ${i.csosn}` : i.cst ? ` · CST ${i.origem ?? ""}${i.cst}` : ""}
              </div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 8 }}>
              <div style={{ gridColumn: "span 2", minWidth: 0 }}>
                <Select label="Produto do cadastro" value={i.produtoProprioId || ""}
                  onChange={(e) => mudar(k, {
                    produtoProprioId: e.target.value, qtdManual: false,
                    ...sugerirConversao(i, porId.get(e.target.value), contexto),
                  })}
                  options={[
                    { value: "", label: "— código do fornecedor —" },
                    ...ativos.map((p) => ({ value: p.id, label: `${p.codigo ? `${p.codigo} · ` : ""}${p.nome}` })),
                  ]} />
              </div>
              <Input label="CFOP de entrada" value={i.cfopEntrada} inputMode="numeric" maxLength={4}
                onChange={(e) => mudar(k, { cfopEntrada: e.target.value.replace(/\D/g, ""), cfopManual: true })} />
              <Input label="CST ICMS" value={i.cstEntrada} inputMode="numeric" maxLength={3} placeholder="040"
                onChange={(e) => mudar(k, { cstEntrada: e.target.value.replace(/\D/g, "") })} />
            </div>
            {converte && (
              <div style={{ background: "#FFF8EE", borderRadius: 8, padding: "8px 10px", display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ fontSize: 12, color: COLORS.cinzaEscuro, lineHeight: 1.5 }}>
                  <b>Unidade de entrada:</b> o fornecedor faturou em {i.unidade || "—"}, o produto é vendido em {daVenda}. Escolha como a nota entra.
                </div>
                <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 12.5 }}>
                  <button type="button" style={atalho} onClick={() => mudar(k, { ...manterDoFornecedor(i), qtdManual: true })}>
                    Manter como o fornecedor ({qtd(i.quantidade)} {unidadeLimpa(i.unidade)})
                  </button>
                  <button type="button" style={atalho} onClick={() => mudar(k, {
                    unidadeEntrada: daVenda, qtdManual: false,
                    quantidadeEntrada: fatorDeConversaoPara(i, produto, contexto),
                  })}>
                    Converter para {daVenda}{sugestao > 0 ? ` (${qtd(sugestao)} ${daVenda})` : ""}
                  </button>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "110px 150px", gap: 10 }}>
                  <Input label="Unidade *" value={i.unidadeEntrada ?? ""} maxLength={6}
                    onChange={(e) => {
                      const unidadeEntrada = unidadeLimpa(e.target.value);
                      // Voltou para a unidade do fornecedor: a quantidade é a dele.
                      const igual = unidadeEntrada && unidadeEntrada === unidadeLimpa(i.unidade);
                      mudar(k, { unidadeEntrada, qtdManual: true, ...(igual ? { quantidadeEntrada: paraNumero(i.quantidade) } : {}) });
                    }} />
                  <Input label={`Quantidade em ${i.unidadeEntrada || "…"} *`} type="number" inputMode="decimal" step="any"
                    value={i.quantidadeEntrada ?? ""}
                    onChange={(e) => mudar(k, { quantidadeEntrada: e.target.value, qtdManual: true })} />
                </div>
                <div style={{ fontSize: 12, color: COLORS.cinzaEscuro, lineHeight: 1.5 }}>
                  {convertida > 0 && paraNumero(i.quantidade) > 0 ? (
                    <>
                      Entra como <b>{qtd(convertida)} {i.unidadeEntrada}</b>
                      {mantida ? " — igual à nota do fornecedor" : <>{" · "}{qtd(convertida / paraNumero(i.quantidade))} {i.unidadeEntrada} por {i.unidade}</>}
                      {paraNumero(i.total) > 0 && <>{" · "}{brl(paraNumero(i.total) / convertida)} por {i.unidadeEntrada}</>}
                    </>
                  ) : (
                    <span style={{ color: COLORS.laranjaEscuro }}>Não achei o peso no cadastro nem na descrição: digite a quantidade, ou mantenha como o fornecedor.</span>
                  )}
                  {convertida > 0 && unidadeLimpa(i.unidadeEntrada) !== daVenda && grupoDaUnidade(i.unidadeEntrada) === grupoDaUnidade(daVenda) && (
                    <div style={{ color: COLORS.laranjaEscuro }}>
                      Nas notas de venda este produto sai como {daVenda}; aqui vai entrar como {i.unidadeEntrada} (sigla diferente na escrituração).
                    </div>
                  )}
                  {convertida > 0 && grupoDaUnidade(i.unidadeEntrada) !== grupoDaUnidade(daVenda) && (
                    <div style={{ color: COLORS.laranjaEscuro }}>
                      Este produto sai em {daVenda} nas notas de venda e vai entrar em {i.unidadeEntrada}: o mesmo código fica com duas unidades na escrituração.
                    </div>
                  )}
                </div>
              </div>
            )}
            {i.cfopEntrada !== sugerido && sugerido && (
              <div style={{ fontSize: 12, color: COLORS.cinza }}>
                Sugerido para CFOP {i.cfop}: <button type="button" onClick={() => mudar(k, { cfopEntrada: sugerido, cfopManual: false })}
                  style={{ background: "none", border: "none", color: COLORS.verde, fontWeight: 600, cursor: "pointer", padding: 0 }}>{sugerido}</button>
              </div>
            )}
            {erros.map((m) => <div key={m} style={{ fontSize: 12, color: COLORS.vermelho }}>{m}</div>)}
            {alertas.map((m) => <div key={m} style={{ fontSize: 12, color: COLORS.laranjaEscuro }}>{m}</div>)}
          </div>
        );
      })}
    </div>
  );
};

export default ConferenciaItens;
