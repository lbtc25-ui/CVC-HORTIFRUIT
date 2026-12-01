import { useState } from "react";

import { Btn, Card, Input, Select, TabelaRolavel } from "../components/ui";
import { useAuth } from "../contexts/auth-context";
import { PERIODOS, intervaloDoPeriodo, rotuloIntervalo } from "../lib/analise";
import { hojeISO } from "../lib/datas";
import { FORMATOS_EXPORTACAO, exportarRelatorio } from "../lib/exportar";
import { nomeComPeriodo, textoDaCelula } from "../lib/exportarFormato";
import { contaVeAba } from "../lib/permissoes";
import { SECOES_RELATORIO, relatorioGeral } from "../lib/relatorios";
import { COLORS } from "../lib/tema";

/**
 * Relatório geral: um arquivo só com tudo o que aconteceu no período —
 * vendas, cobrança, fechamento dos CDs, compras, despesas, combustível,
 * folha, contas a pagar e perdas. Cada seção só aparece para quem enxerga
 * a aba dela (quem não vê Compras não leva o custo da mercadoria).
 */
export default function Relatorios({ dados }) {
  const { usuario } = useAuth();
  const disponiveis = SECOES_RELATORIO.filter((s) => contaVeAba(usuario, s.aba));
  const [periodo, setPeriodo] = useState("mesPassado");
  const [de, setDe] = useState("");
  const [ate, setAte] = useState("");
  const [escolhidas, setEscolhidas] = useState(() => new Set(disponiveis.map((s) => s.id)));
  const [ocupado, setOcupado] = useState(null);

  const intervalo = intervaloDoPeriodo(periodo, de, ate);
  const datasInvalidas = periodo === "personalizado" && (!de || !ate || de > ate);
  const ids = disponiveis.map((s) => s.id).filter((id) => escolhidas.has(id));
  const hoje = hojeISO();

  // A primeira tabela do relatório é o resumo — mostra na tela antes de baixar.
  const resumo = datasInvalidas || !ids.length ? null : relatorioGeral(dados, intervalo, ids, hoje)[0];

  const alternar = (id) => setEscolhidas((atual) => {
    const n = new Set(atual);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });

  const exportar = async (formato) => {
    setOcupado(formato);
    try {
      await exportarRelatorio(formato, {
        arquivo: nomeComPeriodo("relatorio-geral-cvc", intervalo),
        titulo: `Relatório geral — ${rotuloIntervalo(intervalo)}`,
        tabelas: relatorioGeral(dados, intervalo, ids, hoje),
      });
    } catch (erro) {
      alert(`Não foi possível gerar o arquivo: ${erro?.message ?? erro}`);
    } finally {
      setOcupado(null);
    }
  };

  const bloqueado = !!ocupado || datasInvalidas || ids.length === 0;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
      <p style={{ margin: 0, fontSize: 14, color: COLORS.cinza, maxWidth: 640, lineHeight: 1.5 }}>
        Junte num arquivo só o que aconteceu no período. Cada aba também tem o seu botão
        <strong> Exportar</strong>, para levar só aquela parte.
      </p>

      <Card style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12, alignItems: "end" }}>
          <Select label="Período" value={periodo} onChange={(e) => setPeriodo(e.target.value)}
            options={PERIODOS.map((p) => ({ value: p.value, label: p.label }))} />
          {periodo === "personalizado" && (
            <>
              <Input label="De" type="date" value={de} onChange={(e) => setDe(e.target.value)} />
              <Input label="Até" type="date" value={ate} onChange={(e) => setAte(e.target.value)} />
            </>
          )}
        </div>
        <div style={{ fontSize: 13, color: datasInvalidas ? COLORS.vermelho : COLORS.cinza }}>
          {datasInvalidas ? "Escolha as duas datas (a primeira antes da segunda)." : rotuloIntervalo(intervalo)}
        </div>

        <div>
          <div style={{ fontSize: 13, fontWeight: 600, color: COLORS.cinzaEscuro, marginBottom: 8 }}>O que entra</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            {disponiveis.map((s) => (
              <label key={s.id} style={{
                display: "flex", alignItems: "center", gap: 6, padding: "6px 12px", borderRadius: 20, cursor: "pointer",
                fontSize: 13, background: escolhidas.has(s.id) ? COLORS.verdePale : COLORS.cinzaClaro,
                color: escolhidas.has(s.id) ? COLORS.verde : COLORS.cinzaEscuro,
              }}>
                <input type="checkbox" checked={escolhidas.has(s.id)} onChange={() => alternar(s.id)} />
                {s.rotulo}
              </label>
            ))}
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {FORMATOS_EXPORTACAO.map((f, i) => (
            <Btn key={f.valor} variant={i === 0 ? "primary" : "ghost"} disabled={bloqueado} onClick={() => exportar(f.valor)}>
              {ocupado === f.valor ? "Gerando…" : `Baixar ${f.rotulo}`}
            </Btn>
          ))}
        </div>
      </Card>

      {resumo && (
        <Card style={{ padding: 0, overflow: "hidden" }}>
          <h3 style={{ margin: 0, padding: "18px 22px 10px", fontSize: 16, color: COLORS.cinzaEscuro }}>
            Resumo — {rotuloIntervalo(intervalo)}
          </h3>
          <TabelaRolavel>
            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 420 }}>
              <tbody>
                {resumo.linhas.map((l, i) => {
                  const novaSecao = i === 0 || resumo.linhas[i - 1].secao !== l.secao;
                  return (
                    <tr key={`${l.secao}-${l.indicador}`} style={{ borderTop: `1px solid ${COLORS.cinzaClaro}` }}>
                      <td style={{ padding: "9px 22px", fontSize: 13, fontWeight: 700, color: COLORS.verde, whiteSpace: "nowrap" }}>
                        {novaSecao ? l.secao : ""}
                      </td>
                      <td style={{ padding: "9px 12px", fontSize: 13, color: COLORS.cinzaEscuro }}>{l.indicador}</td>
                      <td style={{ padding: "9px 22px", fontSize: 13, fontWeight: 600, color: COLORS.cinzaEscuro, textAlign: "right", whiteSpace: "nowrap" }}>
                        {textoDaCelula(l.valor, l.tipo)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TabelaRolavel>
        </Card>
      )}
    </div>
  );
}
