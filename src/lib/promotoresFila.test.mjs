import assert from "node:assert/strict";
import { test } from "node:test";

import { alvoDaOp, aplicarFila } from "./promotoresFila.js";

const base = () => ({
  rotas: [{
    id: "r1", data: "2026-11-05", status: "pendente", paradas: [
      { id: "p1", ordem: 1, status: "pendente" },
      { id: "p2", ordem: 2, status: "pendente" },
    ],
  }],
  acoes: [{ id: "a1", status: "pendente" }],
});

test("rota feita inteira sem internet aparece concluída", () => {
  const fotos = (p) => ["chegada", "antes", "depois"].map((t) => ({ tipo: "foto", paradaId: p, tipoFoto: t, caminho: `u/${p}/${t}.jpg`, em: "T" }));
  const fila = [
    { tipo: "continuarHoje", rotaId: "r1", hoje: "2026-11-06" },
    { tipo: "iniciarRota", rotaId: "r1", em: "T0" },
    ...fotos("p1"), { tipo: "concluirParada", paradaId: "p1", em: "T1" },
  ];
  let { rotas } = aplicarFila(base(), fila);
  assert.equal(rotas[0].data, "2026-11-06");
  assert.equal(rotas[0].status, "em_andamento");
  assert.equal(rotas[0].paradas[0].status, "concluida");
  assert.equal(rotas[0].paradas[0].fotoDepois, "u/p1/depois.jpg");
  assert.equal(rotas[0].paradas[0].pendenteEnvio, true);
  assert.equal(rotas[0].paradas[1].status, "pendente");

  ({ rotas } = aplicarFila(base(), [...fila, ...fotos("p2"), { tipo: "concluirParada", paradaId: "p2", em: "T2" }]));
  assert.equal(rotas[0].status, "concluida");
  assert.equal(rotas[0].concluidaEm, "T2");
});

test("aplicar de novo o que o servidor já tem não muda nada", () => {
  const servidor = base();
  servidor.rotas[0].status = "em_andamento";
  servidor.rotas[0].iniciadaEm = "SERVIDOR";
  servidor.rotas[0].paradas[0] = { ...servidor.rotas[0].paradas[0], status: "em_andamento", chegadaEm: "SERVIDOR", fotoChegada: "x" };
  const { rotas } = aplicarFila(servidor, [
    { tipo: "iniciarRota", rotaId: "r1", em: "LOCAL" },
    { tipo: "foto", paradaId: "p1", tipoFoto: "chegada", caminho: "x", em: "LOCAL" },
  ]);
  assert.equal(rotas[0].iniciadaEm, "SERVIDOR");
  assert.equal(rotas[0].paradas[0].chegadaEm, "SERVIDOR");
});

test("ação concluída offline", () => {
  const { acoes } = aplicarFila(base(), [{ tipo: "concluirAcao", acaoId: "a1", caminho: "f.jpg", observacao: "ok", em: "T" }]);
  assert.deepEqual([acoes[0].status, acoes[0].foto, acoes[0].observacao], ["concluida", "f.jpg", "ok"]);
});

test("alvo da operação", () => {
  assert.equal(alvoDaOp({ paradaId: "p1", rotaId: "r1" }), "p1");
  assert.equal(alvoDaOp({ rotaId: "r1" }), "r1");
});
