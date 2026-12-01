import { useState } from "react";

import { FiltroPills } from "../components/ui";
import ConciliacaoBancaria from "./ConciliacaoBancaria";
import Relatorios from "./Relatorios";

/**
 * Relatórios e conciliação bancária numa aba só do menu: os relatórios do
 * período e, ao lado, a conferência do extrato do banco — os dois com o
 * número da NF dos pedidos, para bater um com o outro.
 *
 * O link antigo ?aba=conciliacao abre direto na conciliação (`inicial`).
 */
export default function RelatoriosEConciliacao({ dados, setDados, categorias, inicial = "relatorios" }) {
  const [parte, setParte] = useState(inicial);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <FiltroPills selecionado={parte} aoSelecionar={setParte} opcoes={[
        { valor: "relatorios", rotulo: "Relatórios" },
        { valor: "conciliacao", rotulo: "Conciliação bancária" },
      ]} />
      {/* As duas ficam montadas: trocar de parte não perde o que estava na tela. */}
      <div hidden={parte !== "relatorios"}><Relatorios dados={dados} /></div>
      <div hidden={parte !== "conciliacao"}><ConciliacaoBancaria dados={dados} setDados={setDados} categorias={categorias} /></div>
    </div>
  );
}
