import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Btn, Input, Select } from "./ui";
import { PERIODOS, intervaloDoPeriodo, rotuloIntervalo } from "../lib/analise";
import { hojeISO } from "../lib/datas";
import { FORMATOS_EXPORTACAO, exportarRelatorio } from "../lib/exportar";
import { nomeComPeriodo } from "../lib/exportarFormato";
import { relatorioDaSecao } from "../lib/relatorios";
import { COLORS } from "../lib/tema";

/**
 * Botão "Exportar ▾" de cada aba: abre um painelzinho com o período (quando
 * a aba não tem filtro de período próprio) e os três formatos — Excel, PDF e
 * CSV. As bibliotecas de geração só entram quando alguém clica (import
 * dinâmico em src/lib/exportar.js).
 *
 * `gerar(intervalo)` devolve `{ arquivo, titulo, tabelas }` (pode ser
 * Promise). Com `comPeriodo`, `intervalo` é o {de, ate} escolhido aqui; sem,
 * é `undefined` e a aba usa o recorte dos próprios filtros.
 */
export default function MenuExportar({
  gerar, comPeriodo = false, periodoInicial = "mes", rotulo = "Exportar",
  descricao = "Exporta o período e os filtros escolhidos na tela.",
}) {
  const [aberto, setAberto] = useState(false);
  const [ocupado, setOcupado] = useState(null);
  const [periodo, setPeriodo] = useState(periodoInicial);
  const [de, setDe] = useState("");
  const [ate, setAte] = useState("");
  const caixa = useRef(null);
  // O painel abre alinhado pela direita do botão; sem espaço à esquerda
  // (botão perto da borda, no celular), abre alinhado pela esquerda.
  const [pelaEsquerda, setPelaEsquerda] = useState(false);
  useLayoutEffect(() => {
    if (aberto && caixa.current) setPelaEsquerda(caixa.current.getBoundingClientRect().right < 296);
  }, [aberto]);

  useEffect(() => {
    if (!aberto) return undefined;
    const fora = (e) => { if (caixa.current && !caixa.current.contains(e.target)) setAberto(false); };
    const esc = (e) => { if (e.key === "Escape") setAberto(false); };
    document.addEventListener("mousedown", fora);
    document.addEventListener("touchstart", fora);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", fora);
      document.removeEventListener("touchstart", fora);
      document.removeEventListener("keydown", esc);
    };
  }, [aberto]);

  const intervalo = comPeriodo ? intervaloDoPeriodo(periodo, de, ate) : undefined;
  const datasInvalidas = comPeriodo && periodo === "personalizado" && (!de || !ate || de > ate);

  const exportar = async (formato) => {
    setOcupado(formato);
    try {
      const relatorio = await gerar(intervalo);
      await exportarRelatorio(formato, relatorio);
      setAberto(false);
    } catch (erro) {
      alert(`Não foi possível gerar o arquivo: ${erro?.message ?? erro}`);
    } finally {
      setOcupado(null);
    }
  };

  return (
    <div ref={caixa} style={{ position: "relative" }}>
      <Btn variant="ghost" onClick={() => setAberto((a) => !a)} aria-expanded={aberto} aria-haspopup="dialog">
        {ocupado ? "Gerando…" : `${rotulo} ▾`}
      </Btn>
      {aberto && (
        <div role="dialog" aria-label="Exportar relatório" style={{
          position: "absolute", ...(pelaEsquerda ? { left: 0 } : { right: 0 }), top: "calc(100% + 6px)", zIndex: 40,
          width: 280, maxWidth: "calc(100vw - 32px)", padding: 14, borderRadius: 10,
          background: COLORS.branco, border: `1px solid ${COLORS.cinzaClaro}`,
          boxShadow: "0 8px 28px rgba(0,0,0,0.16)", display: "flex", flexDirection: "column", gap: 10,
        }}>
          {comPeriodo ? (
            <>
              <Select label="Período" value={periodo} onChange={(e) => setPeriodo(e.target.value)}
                options={PERIODOS.map((p) => ({ value: p.value, label: p.label }))} />
              {periodo === "personalizado" && (
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <Input label="De" type="date" value={de} onChange={(e) => setDe(e.target.value)} />
                  <Input label="Até" type="date" value={ate} onChange={(e) => setAte(e.target.value)} />
                </div>
              )}
              {!datasInvalidas && (
                <span style={{ fontSize: 12, color: COLORS.cinza }}>{rotuloIntervalo(intervalo)}</span>
              )}
            </>
          ) : (
            <span style={{ fontSize: 12, color: COLORS.cinza }}>{descricao}</span>
          )}
          <div style={{ fontSize: 13, fontWeight: 600, color: COLORS.cinzaEscuro }}>Formato</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {FORMATOS_EXPORTACAO.map((f) => (
              <Btn key={f.valor} variant="secondary" disabled={!!ocupado || datasInvalidas}
                onClick={() => exportar(f.valor)} style={{ justifyContent: "center" }}>
                {ocupado === f.valor ? "Gerando…" : f.rotulo}
              </Btn>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Uma seção do relatório (src/lib/relatorios.js) pelo período escolhido no
 * próprio menu — para as abas que não têm filtro de período.
 */
export function ExportarSecao({ secao, dados, arquivo, titulo }) {
  return (
    <MenuExportar comPeriodo gerar={(intervalo) => ({
      arquivo: nomeComPeriodo(arquivo, intervalo),
      titulo: `${titulo} — ${rotuloIntervalo(intervalo)}`,
      tabelas: relatorioDaSecao(secao, dados, intervalo, hojeISO()).tabelas,
    })} />
  );
}
