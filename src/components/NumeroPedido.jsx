import { useState } from "react";
import { Btn, Input, Modal } from "./ui";
import { formatarData } from "../lib/datas";
import { nomeDoCliente } from "../lib/notas";
import { chaveDoItem, rotuloUnidade } from "../lib/pedidoItens";
import { COLORS, brl, kg } from "../lib/tema";

/** Detalhe de um pedido (itens, preços, total, caixas IFCO) — usado em Vendas e no Romaneio. */
export const DetalhePedidoModal = ({ venda: d, dados, setDados, aviso, onClose }) => (
  <Modal title={`Pedido #${d.numero ?? "—"}`} onClose={onClose}>
    <div style={{ display: "flex", flexDirection: "column", gap: 10, fontSize: 13, color: COLORS.cinzaEscuro }}>
      <div><strong>{nomeDoCliente(dados, d.lojaId)}</strong> · {formatarData(d.data)}</div>
      {aviso && <div style={{ fontSize: 12, color: COLORS.cinza }}>{aviso}</div>}
      {d.itens.map((i) => {
        const p = dados.produtos.find((x) => x.id === i.produtoId);
        const bonif = i.natureza === "bonificacao";
        return (
          <div key={chaveDoItem(i)} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
            <span>
              {p?.nome} × {i.qty} {rotuloUnidade(p, i.qty, i.unidade)} <span style={{ color: COLORS.cinza }}>({kg(i.kgTotal)})</span>
              {!bonif && (
                <span style={{ display: "block", fontSize: 11, color: COLORS.cinza }}>
                  {brl(i.precoUnitario)}/{rotuloUnidade(p, 1, i.unidade)}
                  {Number(i.kgTotal) > 0 && Number(i.qty) > 0 && <> · {brl((i.qty * i.precoUnitario) / i.kgTotal)}/kg</>}
                </span>
              )}
            </span>
            <strong>{bonif ? "—" : brl(i.qty * i.precoUnitario)}</strong>
          </div>
        );
      })}
      <div style={{ display: "flex", justifyContent: "space-between", borderTop: `1px solid ${COLORS.cinzaClaro}`, paddingTop: 8 }}>
        <span>Total</span><strong style={{ color: COLORS.verde }}>{brl(d.total)}</strong>
      </div>
      {setDados && <CaixasIfcoDoPedido key={`${d.id}-${d.caixasIfco ?? 0}`} venda={d} setDados={setDados} />}
    </div>
  </Modal>
);

/**
 * "#número" do pedido que abre o detalhe (itens, preços, total) ao clicar —
 * para qualquer tela que liste pedidos. `setDados` é opcional: sem ele o
 * detalhe abre só para leitura (sem o campo de caixas IFCO).
 */
const NumeroPedido = ({ venda, dados, setDados, style }) => {
  const [aberto, setAberto] = useState(false);
  if (!venda) return <>#—</>;
  return (
    <>
      <button type="button" onClick={(e) => { e.stopPropagation(); setAberto(true); }} title="Ver o pedido"
        style={{ background: "none", border: "none", cursor: "pointer", padding: 0, font: "inherit", fontWeight: "inherit", color: "inherit", textDecoration: "underline dotted", textUnderlineOffset: 3, ...style }}>
        #{venda.numero ?? "—"}
      </button>
      {aberto && <DetalhePedidoModal venda={venda} dados={dados} setDados={setDados} onClose={() => setAberto(false)} />}
    </>
  );
};

/**
 * Caixas IFCO de um pedido que já tem NF-e: os itens e preços ficam travados
 * (são fiscais), mas a quantidade de caixas não está na nota — pode ser
 * lançada ou corrigida a qualquer hora, e refaz a taxa por caixa do pedido.
 */
const CaixasIfcoDoPedido = ({ venda, setDados }) => {
  const [valor, setValor] = useState(venda.caixasIfco ? String(venda.caixasIfco) : "");
  const novo = Math.max(0, Math.round(Number(String(valor).replace(",", ".")) || 0));
  const mudou = novo !== (Number(venda.caixasIfco) || 0);
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "flex-end", borderTop: `1px solid ${COLORS.cinzaClaro}`, paddingTop: 10 }}>
      <div style={{ flex: 1 }}>
        <Input label="Caixas IFCO (não mexe na nota)" type="number" inputMode="numeric" min="0" step="1" placeholder="0 = não usou IFCO"
          value={valor} onChange={(e) => setValor(e.target.value)} />
      </div>
      <Btn disabled={!mudou}
        onClick={() => setDados((d) => ({ ...d, vendas: d.vendas.map((v) => (v.id === venda.id ? { ...v, caixasIfco: novo } : v)) }))}>
        Salvar
      </Btn>
    </div>
  );
};

export default NumeroPedido;
