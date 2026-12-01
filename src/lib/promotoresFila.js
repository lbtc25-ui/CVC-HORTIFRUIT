/**
 * Parte pura do modo offline do promotor (sem IndexedDB nem Supabase):
 * aplica as operações ainda na fila sobre a cópia das rotas e ações, para a
 * tela mostrar o que o promotor já fez antes de subir. Ver promotoresOffline.js.
 */

const CAMPO_FOTO = { chegada: "fotoChegada", antes: "fotoAntes", depois: "fotoDepois" };

// ─── Aplicar a fila sobre a cópia (o que a tela mostra) ─────────────────────

/** Entidade que a operação altera — operações que falharam travam as seguintes do mesmo alvo. */
export const alvoDaOp = (op) => op.paradaId ?? op.acaoId ?? op.rotaId;

function aplicarOp(rotas, acoes, op) {
  const pendente = { pendenteEnvio: true };
  if (op.tipo === "iniciarRota" || op.tipo === "continuarHoje") {
    rotas = rotas.map((r) => {
      if (r.id !== op.rotaId) return r;
      if (op.tipo === "iniciarRota") {
        return r.status === "pendente" ? { ...r, ...pendente, status: "em_andamento", iniciadaEm: op.em } : r;
      }
      return r.data < op.hoje && (r.status === "pendente" || r.status === "em_andamento")
        ? { ...r, ...pendente, data: op.hoje }
        : r;
    });
  }

  if (op.tipo === "foto" || op.tipo === "concluirParada") {
    rotas = rotas.map((r) => {
      if (!r.paradas.some((p) => p.id === op.paradaId)) return r;
      const paradas = r.paradas.map((p) => {
        if (p.id !== op.paradaId) return p;
        if (op.tipo === "foto") {
          const novo = { ...p, ...pendente, [CAMPO_FOTO[op.tipoFoto]]: op.caminho };
          if (op.tipoFoto === "chegada") {
            novo.status = p.status === "concluida" ? p.status : "em_andamento";
            novo.chegadaEm = p.chegadaEm ?? op.em;
          }
          return novo;
        }
        return { ...p, ...pendente, status: "concluida", concluidaEm: p.concluidaEm ?? op.em };
      });
      // O banco fecha a rota sozinho (trigger) quando a última parada conclui.
      const completa = paradas.every((p) => p.status === "concluida");
      return {
        ...r,
        paradas,
        status: completa ? "concluida" : r.status === "pendente" ? "em_andamento" : r.status,
        concluidaEm: completa ? (r.concluidaEm ?? op.em) : r.concluidaEm,
      };
    });
  }

  if (op.tipo === "concluirAcao") {
    acoes = acoes.map((a) =>
      a.id === op.acaoId
        ? { ...a, ...pendente, status: "concluida", foto: op.caminho, observacao: op.observacao ?? "", concluidaEm: a.concluidaEm ?? op.em }
        : a
    );
  }

  return { rotas, acoes };
}

export function aplicarFila(base, fila) {
  let { rotas, acoes } = base;
  for (const op of fila) ({ rotas, acoes } = aplicarOp(rotas, acoes, op));
  return { rotas, acoes };
}
