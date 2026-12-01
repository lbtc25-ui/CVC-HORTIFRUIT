import { useEffect, useState } from "react";

import { COLORS } from "../lib/tema";
import { useOnlineStatus } from "../hooks/useOnlineStatus";
import { useSyncStatus } from "../hooks/useSyncStatus";
import { observarFilaPromotor } from "../lib/promotoresOffline";

function descrever(status) {
  if (!status.configurado) return { cor: COLORS.cinza, texto: "Modo local", titulo: "Supabase não configurado — dados só neste aparelho" };
  if (!status.online) return { cor: COLORS.laranjaEscuro, texto: "Offline", titulo: "Sem conexão. As alterações ficam na fila." };
  if (status.sincronizando) return { cor: COLORS.azul, texto: "Sincronizando…", titulo: "Enviando e recebendo dados" };
  if (status.falhas > 0) return { cor: COLORS.vermelho, texto: `${status.falhas} com erro`, titulo: status.erro || "Operações que não puderam ser enviadas" };
  if (status.pendentes > 0) return { cor: COLORS.laranja, texto: `${status.pendentes} na fila`, titulo: "Aguardando envio para a nuvem" };
  if (status.erro) return { cor: COLORS.vermelho, texto: "Erro", titulo: status.erro };
  return { cor: COLORS.verdeClaro, texto: "Sincronizado", titulo: status.ultimaSync ? `Última sincronização: ${new Date(status.ultimaSync).toLocaleString("pt-BR")}` : "Tudo em dia" };
}

/**
 * O promotor não usa a sincronização geral (ver useDados `ativo`): o que
 * importa para ele é a fila de fotos e paradas de promotoresOffline.js.
 */
function descreverPromotor(online, fila) {
  if (fila.falhas > 0) return { cor: COLORS.vermelho, texto: `${fila.falhas} com erro`, titulo: fila.erro || "Registros recusados pelo servidor" };
  if (!online) return { cor: COLORS.laranjaEscuro, texto: fila.pendentes ? `Offline · ${fila.pendentes}` : "Offline", titulo: "Sem conexão. Fotos e paradas ficam guardadas no celular." };
  if (fila.pendentes > 0) return { cor: COLORS.laranja, texto: fila.enviando ? "Enviando…" : `${fila.pendentes} na fila`, titulo: "Aguardando envio para a nuvem" };
  return { cor: COLORS.verdeClaro, texto: "Sincronizado", titulo: "Tudo enviado" };
}

function useFilaPromotor() {
  const [fila, setFila] = useState({ pendentes: 0, falhas: 0, enviando: false, erro: null });
  useEffect(() => observarFilaPromotor(setFila), []);
  return fila;
}

/** Indicador compacto de conexão/sincronização para o cabeçalho. */
export default function SyncBadge({ onClick, promotor = false }) {
  const status = useSyncStatus();
  const online = useOnlineStatus();
  const fila = useFilaPromotor();
  const { cor, texto, titulo } = promotor ? descreverPromotor(online, fila) : descrever(status);
  const animar = promotor ? fila.enviando : status.sincronizando;

  return (
    <button
      type="button"
      onClick={onClick}
      title={titulo}
      style={{
        display: "flex", alignItems: "center", gap: 7, padding: "6px 12px",
        borderRadius: 20, border: `1px solid ${COLORS.cinzaClaro}`,
        background: COLORS.branco, cursor: onClick ? "pointer" : "default",
        fontSize: 12, fontWeight: 600, color: COLORS.cinzaEscuro, whiteSpace: "nowrap",
      }}
    >
      <span
        style={{
          width: 8, height: 8, borderRadius: "50%", background: cor, flexShrink: 0,
          animation: animar ? "cc-pulsar 1s ease-in-out infinite" : "none",
        }}
      />
      {texto}
    </button>
  );
}
