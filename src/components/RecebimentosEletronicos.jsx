import { useEffect, useState } from "react";

import { consultarInstituicao, mascaraCnpj } from "../lib/cadastro";
import { problemasRecebimento, valorDigitado } from "../lib/sped/pagamentosEletronicos";
import { carregarRecebimentos, linhaVazia, salvarRecebimentos } from "../lib/sped/recebimentosDoMes";
import { COLORS } from "../lib/tema";
import { Btn, Card, Input } from "./ui";

/**
 * Recebimentos por Pix, cartão, boleto, transferência… do mês, por banco ou
 * instituição de pagamento — viram o registro 1601 do SPED Fiscal. Onde e
 * como ficam salvos: lib/sped/recebimentosDoMes.js.
 *
 * O pai guarda o valor ({ mes, linhas, semRecebimento }) e monta este
 * componente com key={mes}: cada mês começa do zero e carrega o seu.
 */

const brl = (v) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const RecebimentosEletronicos = ({ mes, valor, aoMudar }) => {
  const [buscando, setBuscando] = useState(null);
  const [aviso, setAviso] = useState("");
  const [salvoNaNuvem, setSalvoNaNuvem] = useState(null);
  const carregado = valor?.mes === mes;

  // Ao abrir o mês: carrega o que já foi digitado.
  useEffect(() => {
    let vivo = true;
    carregarRecebimentos(mes).then((v) => { if (vivo) aoMudar(v); });
    return () => { vivo = false; };
    // aoMudar é o setState do pai: estável.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mes]);

  // Grava 0,8 s depois da última tecla.
  useEffect(() => {
    if (!carregado) return undefined;
    const t = setTimeout(() => salvarRecebimentos(valor).then(setSalvoNaNuvem), 800);
    return () => clearTimeout(t);
  }, [carregado, valor]);

  if (!carregado) {
    return <Card style={{ fontSize: 13, color: COLORS.cinza }}>Carregando os recebimentos eletrônicos do mês...</Card>;
  }

  const { linhas, semRecebimento } = valor;
  const mudar = (novo) => aoMudar({ ...valor, ...novo });
  const mudarLinha = (i, campos) => mudar({ linhas: linhas.map((r, j) => (j === i ? { ...r, ...campos } : r)) });
  const total = linhas.reduce((s, r) => s + valorDigitado(r.vendas) + valorDigitado(r.outros), 0);

  const buscar = async (i) => {
    setBuscando(i);
    setAviso("");
    try {
      const dados = await consultarInstituicao(linhas[i].cnpj);
      mudarLinha(i, dados);
      if (!dados.codMunicipio) setAviso("A consulta não trouxe o código IBGE do município — digite à mão.");
    } catch (e) {
      setAviso(`Não consegui consultar o CNPJ (${e.message}). Preencha à mão.`);
    } finally {
      setBuscando(null);
    }
  };

  return (
    <Card style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div>
        <div style={{ fontWeight: 700, color: COLORS.cinzaEscuro, marginBottom: 4 }}>
          Recebimentos por pagamento eletrônico — registro 1601 do SPED Fiscal
        </div>
        <div style={{ fontSize: 13, color: COLORS.cinza, lineHeight: 1.5 }}>
          Obrigatório quando a empresa recebeu por Pix, cartão, boleto ou transferência no mês: a SEFAZ cruza com o que os
          bancos e maquininhas declaram a ela. Some, por banco/instituição, o que entrou no mês (extrato ou relatório de
          recebimentos). <strong>Vendas</strong> = recebido por venda de mercadoria; <strong>Outros</strong> = o que entrou e
          não é venda (transferência entre contas próprias, empréstimo, aporte…).
        </div>
      </div>

      {linhas.map((r, i) => {
        const problemas = problemasRecebimento(r);
        return (
          <div key={i} style={{ display: "flex", flexDirection: "column", gap: 6, borderTop: `1px solid ${COLORS.cinzaClaro}`, paddingTop: 10 }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, alignItems: "end" }}>
              <div style={{ display: "flex", gap: 6, alignItems: "flex-end", gridColumn: "span 2", minWidth: 0 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Input label="CNPJ do banco/instituição" value={r.cnpj} inputMode="numeric" placeholder="00.000.000/0000-00"
                    onChange={(e) => mudarLinha(i, { cnpj: mascaraCnpj(e.target.value) })} />
                </div>
                <Btn variant="ghost" icon="search" onClick={() => buscar(i)} disabled={buscando !== null || r.cnpj.replace(/\D/g, "").length !== 14}>
                  {buscando === i ? "..." : "Buscar"}
                </Btn>
              </div>
              <div style={{ gridColumn: "span 2", minWidth: 0 }}>
                <Input label="Nome" value={r.nome} onChange={(e) => mudarLinha(i, { nome: e.target.value })} />
              </div>
              <Input label="Município (IBGE)" value={r.codMunicipio} inputMode="numeric" maxLength={7}
                title={[r.cidade, r.uf].filter(Boolean).join("/")}
                onChange={(e) => mudarLinha(i, { codMunicipio: e.target.value.replace(/\D/g, "") })} />
              <Input label="Vendas (R$)" value={r.vendas} inputMode="decimal" placeholder="0,00"
                onChange={(e) => mudarLinha(i, { vendas: e.target.value })} />
              <Input label="Outros (R$)" value={r.outros} inputMode="decimal" placeholder="0,00"
                onChange={(e) => mudarLinha(i, { outros: e.target.value })} />
              <Btn variant="secondary" icon="trash" onClick={() => mudar({ linhas: linhas.filter((_, j) => j !== i) })}>Tirar</Btn>
            </div>
            {problemas.length > 0 && (
              <div style={{ fontSize: 12.5, color: "#C62828" }}>{problemas.join("; ")}.</div>
            )}
          </div>
        );
      })}

      <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap", justifyContent: "space-between" }}>
        <Btn variant="ghost" icon="plus" onClick={() => mudar({ linhas: [...linhas, linhaVazia()], semRecebimento: false })}>
          Adicionar banco/instituição
        </Btn>
        <div style={{ fontSize: 13, color: COLORS.cinzaEscuro }}>
          Total recebido por meio eletrônico: <strong>{brl(total)}</strong>
          {salvoNaNuvem === false && <span style={{ color: COLORS.cinza }}> · salvo só neste aparelho</span>}
        </div>
      </div>

      <label style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13, color: COLORS.cinzaEscuro }}>
        <input type="checkbox" checked={semRecebimento} disabled={total > 0}
          onChange={(e) => mudar({ semRecebimento: e.target.checked })} />
        Não houve nenhum recebimento por Pix, cartão, boleto ou transferência neste mês
      </label>

      {aviso && <div style={{ fontSize: 12.5, color: "#856404" }}>{aviso}</div>}
    </Card>
  );
};

export default RecebimentosEletronicos;
