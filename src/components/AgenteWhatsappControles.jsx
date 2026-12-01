import { useCallback, useEffect, useState } from "react";

import {
  CONSENTIMENTO, EVENTO_CONFIG_AGENTE, avisarConfigAgente, convidarLoja, definirAvisosDaLoja, lerConfig, listarLojasAvisos,
  salvarConfig,
} from "../lib/agenteWhatsapp";
import { supabaseConfigurado } from "../lib/supabase";
import { COLORS } from "../lib/tema";

/**
 * Os dois controles do Agente WhatsApp que ficam fora da aba dele:
 *
 *   BotaoAgenteWhatsapp   o liga/desliga geral, no cabeçalho do sistema
 *   AvisosWhatsappLoja    enviar / não enviar, na ficha de cada loja
 *
 * O cabeçalho e a aba conversam pelo evento "agente-whatsapp:config": quem
 * muda avisa, e o outro se atualiza sem recarregar.
 */

const EVENTO = EVENTO_CONFIG_AGENTE;

function useConfigAgente() {
  const [config, setConfig] = useState(null);
  useEffect(() => {
    if (!supabaseConfigurado) return undefined;
    let vivo = true;
    // Sem a migracao-76 (ou sem permissão), o botão simplesmente não aparece.
    lerConfig().then((c) => { if (vivo) setConfig(c); }).catch(() => {});
    const ouvir = (e) => setConfig(e.detail);
    window.addEventListener(EVENTO, ouvir);
    return () => { vivo = false; window.removeEventListener(EVENTO, ouvir); };
  }, []);
  return config;
}

const Bolinha = ({ ligado }) => (
  <span style={{ width: 8, height: 8, borderRadius: 99, background: ligado ? "#25D366" : COLORS.cinza, flexShrink: 0 }} />
);

/** Liga/desliga geral do agente. Sócio master muda; o assistente só vê. */
export function BotaoAgenteWhatsapp({ compacto = false, aoAbrir }) {
  const config = useConfigAgente();
  const [salvando, setSalvando] = useState(false);
  if (!config) return null;

  const ligado = Boolean(config.ativo);
  async function alternar() {
    if (!config.podeEditar) { aoAbrir?.(); return; }
    const pergunta = ligado
      ? "Desligar o Agente WhatsApp? Nenhuma mensagem sai para os clientes até ligar de novo."
      : config.numeroTeste
        ? `Ligar o Agente WhatsApp em MODO TESTE? As mensagens vão só para ${config.numeroTeste}.`
        : "Ligar o Agente WhatsApp? As mensagens automáticas passam a sair para os clientes.";
    if (!window.confirm(pergunta)) return;
    setSalvando(true);
    try {
      avisarConfigAgente(await salvarConfig({ ativo: !ligado }));
    } catch (erro) {
      window.alert(erro.message);
    } finally {
      setSalvando(false);
    }
  }

  const rotulo = ligado ? (config.numeroTeste ? "WhatsApp: teste" : "WhatsApp ligado") : "WhatsApp desligado";
  return (
    <button type="button" onClick={alternar} disabled={salvando}
      title={config.podeEditar ? `${rotulo} — toque para ${ligado ? "desligar" : "ligar"}` : `${rotulo} — só o sócio master liga ou desliga`}
      aria-label={rotulo}
      style={{
        display: "flex", alignItems: "center", gap: 7, cursor: salvando ? "wait" : "pointer",
        border: `1.5px solid ${ligado ? "#25D366" : COLORS.cinzaClaro}`, borderRadius: 99,
        background: ligado ? "#E8F9EE" : COLORS.branco, color: ligado ? "#1A7F43" : COLORS.cinzaEscuro,
        padding: compacto ? "6px 9px" : "6px 12px", fontSize: 12.5, fontWeight: 700, whiteSpace: "nowrap",
        opacity: salvando ? 0.6 : 1,
      }}>
      <Bolinha ligado={ligado} />
      {compacto ? "WhatsApp" : rotulo}
    </button>
  );
}

/** Na ficha da loja: esta loja recebe as mensagens automáticas? */
export function AvisosWhatsappLoja({ loja }) {
  const [estado, setEstado] = useState({ id: null, recebe: null, consentimento: "nenhum", erro: "" });
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(async () => {
    try {
      const [l] = await listarLojasAvisos(loja.id);
      setEstado({ id: loja.id, recebe: l ? l.recebe : true, consentimento: l?.consentimento ?? "nenhum", erro: "" });
    } catch (erro) {
      setEstado({ id: loja.id, recebe: null, consentimento: "nenhum", erro: erro.message });
    }
  }, [loja.id]);

  useEffect(() => {
    if (!supabaseConfigurado) return undefined;
    const t = setTimeout(carregar, 0);
    return () => clearTimeout(t);
  }, [carregar]);

  if (!supabaseConfigurado) return null;

  async function mudar(recebe) {
    setSalvando(true);
    try {
      await definirAvisosDaLoja(loja.id, recebe);
      setEstado((e) => ({ ...e, id: loja.id, recebe, erro: "" }));
    } catch (erro) {
      setEstado((e) => ({ ...e, erro: erro.message }));
    } finally {
      setSalvando(false);
    }
  }

  async function convidar() {
    const texto = estado.consentimento === "recusado"
      ? "Este cliente respondeu que NÃO quer receber. Mandar o convite de novo mesmo assim?"
      : "Mandar agora o convite (“Deseja receber atualizações em tempo real…?”) para esta loja?";
    if (!window.confirm(texto)) return;
    setSalvando(true);
    try {
      await convidarLoja(loja.id);
      await carregar();
    } catch (erro) {
      setEstado((e) => ({ ...e, erro: erro.message }));
    } finally {
      setSalvando(false);
    }
  }

  const carregado = estado.id === loja.id && estado.recebe !== null;
  const cons = CONSENTIMENTO[estado.consentimento] ?? CONSENTIMENTO.nenhum;
  const recebe = estado.recebe;
  return (
    <div style={{ border: `1px solid ${COLORS.cinzaClaro}`, borderRadius: 10, padding: "12px 14px", display: "flex", flexDirection: "column", gap: 8 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <Bolinha ligado={carregado && recebe} />
        <strong style={{ fontSize: 14, color: COLORS.cinzaEscuro }}>Mensagens automáticas do WhatsApp</strong>
      </div>
      <div style={{ fontSize: 12.5, color: COLORS.cinza }}>
        Pedido confirmado, saída e entrega, promotor em loja e lembrete de pedido
        {loja.telefone ? "." : " — esta loja está sem telefone: cadastre em Editar (ou use o da rede)."}
      </div>
      {estado.erro && <div style={{ fontSize: 12.5, color: COLORS.vermelho }}>{estado.erro}</div>}
      {carregado && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", fontSize: 12.5, color: COLORS.cinzaEscuro }}>
          Resposta ao convite:
          <span style={{ fontSize: 11, fontWeight: 700, color: cons.cor, background: cons.fundo, borderRadius: 99, padding: "2px 9px" }}>{cons.rotulo}</span>
          {recebe && estado.consentimento !== "aceito" && (
            <button type="button" onClick={convidar} disabled={salvando}
              style={{ background: "none", border: "none", color: COLORS.verde, fontWeight: 700, fontSize: 12.5, cursor: "pointer", padding: 0 }}>
              {estado.consentimento === "nenhum" ? "Convidar agora" : "Convidar de novo"}
            </button>
          )}
        </div>
      )}
      {carregado && (
        <div role="radiogroup" aria-label="Mensagens do WhatsApp para esta loja" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {[[true, "Enviar"], [false, "Não enviar"]].map(([valor, rotulo]) => {
            const marcado = recebe === valor;
            const cor = valor ? COLORS.verde : COLORS.vermelho;
            return (
              <button key={rotulo} type="button" role="radio" aria-checked={marcado} disabled={salvando || marcado}
                onClick={() => mudar(valor)}
                style={{
                  padding: "7px 16px", borderRadius: 99, fontSize: 13, fontWeight: 700, cursor: marcado ? "default" : "pointer",
                  border: `1.5px solid ${marcado ? cor : COLORS.cinzaClaro}`,
                  background: marcado ? cor : COLORS.branco, color: marcado ? COLORS.branco : COLORS.cinzaEscuro,
                  opacity: salvando ? 0.6 : 1,
                }}>
                {rotulo}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
