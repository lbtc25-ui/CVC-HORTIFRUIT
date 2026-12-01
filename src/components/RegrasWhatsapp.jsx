import { useMemo, useState } from "react";

import { Btn, Card, Input, Select } from "./ui";
import {
  GATILHOS, MENSAGENS_PERMISSAO, STATUS_MODELO, avisarConfigAgente, excluirRegra, ordenarRegras, previaRegra, regraNova,
  salvarConfig, salvarRegra, sincronizarModelosMeta,
} from "../lib/agenteWhatsapp";
import {
  CAMPOS_GATILHO, DESCRICAO_CAMPOS, EXEMPLO_CAMPOS, modeloMeta, preencherMensagem, resumoRegra, telefoneBonito,
} from "../lib/agenteWhatsappTexto";
import { COLORS } from "../lib/tema";

/**
 * Regras do Agente WhatsApp: QUANDO (gatilho), PARA QUEM (lojas, redes,
 * telefone, cópia para a equipe), SE (condições) e O QUÊ (texto). Para cada
 * acontecimento vale a primeira regra ligada, na ordem, que se encaixar —
 * por isso a lista é por gatilho, com ↑ ↓. Grava em whatsapp_regras
 * (migracao-76); só o sócio master altera.
 */

const DIAS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

export const Chip = ({ children, cor, fundo }) => (
  <span style={{
    display: "inline-block", fontSize: 11, fontWeight: 700, color: cor, background: fundo,
    borderRadius: 99, padding: "2px 9px", whiteSpace: "nowrap",
  }}>{children}</span>
);

export const Chave = ({ ligado, aoMudar, disabled, rotulo }) => (
  <button type="button" role="switch" aria-checked={ligado} aria-label={rotulo} disabled={disabled}
    onClick={(e) => { e.stopPropagation(); aoMudar(!ligado); }}
    style={{
      width: 42, height: 24, borderRadius: 99, border: "none", flexShrink: 0, position: "relative",
      background: ligado ? COLORS.verde : "#CFCFC4", cursor: disabled ? "not-allowed" : "pointer",
      opacity: disabled ? 0.6 : 1, transition: "background 0.15s",
    }}>
    <span style={{
      position: "absolute", top: 3, left: ligado ? 21 : 3, width: 18, height: 18, borderRadius: 99,
      background: COLORS.branco, transition: "left 0.15s", boxShadow: "0 1px 2px rgba(0,0,0,0.25)",
    }} />
  </button>
);

export const Titulo = ({ children, sub, acao }) => (
  <div style={{ marginBottom: 14, display: "flex", gap: 12, alignItems: "flex-start", flexWrap: "wrap" }}>
    <div style={{ flex: "1 1 240px" }}>
      <h3 style={{ margin: 0, fontSize: 16, color: COLORS.cinzaEscuro }}>{children}</h3>
      {sub && <div style={{ fontSize: 12.5, color: COLORS.cinza, marginTop: 3 }}>{sub}</div>}
    </div>
    {acao}
  </div>
);

export const Aviso = ({ children, cor = COLORS.laranjaEscuro, fundo = "#FFF4EC" }) => (
  <div style={{ background: fundo, color: cor, border: `1px solid ${cor}44`, borderRadius: 10, padding: "10px 14px", fontSize: 13, lineHeight: 1.45 }}>
    {children}
  </div>
);

const Secao = ({ titulo, sub, children }) => (
  <div style={{ display: "flex", flexDirection: "column", gap: 10, borderTop: `1px solid ${COLORS.cinzaClaro}`, paddingTop: 14 }}>
    <div>
      <div style={{ fontSize: 12, fontWeight: 800, color: COLORS.verde, textTransform: "uppercase", letterSpacing: 0.6 }}>{titulo}</div>
      {sub && <div style={{ fontSize: 12.5, color: COLORS.cinza, marginTop: 2 }}>{sub}</div>}
    </div>
    {children}
  </div>
);

const Rotulo = ({ children }) => <div style={{ fontSize: 13, fontWeight: 600, color: COLORS.cinzaEscuro, marginBottom: 5 }}>{children}</div>;

const Opcao = ({ marcado, onClick, children, disabled }) => (
  <button type="button" onClick={onClick} disabled={disabled} aria-pressed={marcado}
    style={{
      padding: "7px 13px", borderRadius: 99, fontSize: 13, fontWeight: 700, cursor: disabled ? "default" : "pointer",
      border: `1.5px solid ${marcado ? COLORS.verde : COLORS.cinzaClaro}`,
      background: marcado ? COLORS.verde : COLORS.branco, color: marcado ? COLORS.branco : COLORS.cinzaEscuro,
    }}>{children}</button>
);

/**
 * Situação do modelo da Meta de uma regra: o status do modelo do texto de
 * agora, ou NOVO / INVALIDO se esse texto ainda não foi enviado à Meta.
 * `vigente`: o texto aprovado que continua saindo enquanto o novo não passa.
 */
function situacaoModelo(r) {
  const m = modeloMeta(r.texto, CAMPOS_GATILHO[r.gatilho] ?? [], `cc_${r.gatilho}`);
  const atual = r.metaModelo?.atual;
  const aprovado = r.metaModelo?.aprovado;
  const status = m.problemas.length ? "INVALIDO" : atual?.nome === m.nome ? atual.status : "NOVO";
  return {
    status,
    motivo: m.problemas.length ? m.problemas.join(" ") : atual?.nome === m.nome ? atual.motivo : null,
    vigente: aprovado?.nome && aprovado.nome !== m.nome ? aprovado.texto ?? "o texto anterior" : null,
  };
}

const ChipModelo = ({ r }) => {
  const sit = situacaoModelo(r);
  const st = STATUS_MODELO[sit.status] ?? STATUS_MODELO.PENDING;
  return (
    <span style={{ display: "inline-flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
      <Chip cor={st.cor} fundo={st.fundo}>{st.rotulo}</Chip>
      {sit.vigente && sit.status !== "APPROVED" && <span style={{ fontSize: 11.5, color: COLORS.cinza }}>enquanto isso, vale o texto aprovado antes</span>}
    </span>
  );
};

const normalizar = (t) => String(t ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Escolha de várias redes / lojas / produtos, com busca. */
function SeletorMultiplo({ opcoes, selecionados, aoMudar, disabled, placeholder = "Buscar…" }) {
  const [busca, setBusca] = useState("");
  const marcados = new Set(selecionados ?? []);
  const nomes = new Map(opcoes.map((o) => [o.id, o.nome]));
  const termo = normalizar(busca.trim());
  const lista = opcoes.filter((o) => !marcados.has(o.id) && (!termo || normalizar(o.nome).includes(termo))).slice(0, 60);
  const alternar = (id) => aoMudar(marcados.has(id) ? [...marcados].filter((x) => x !== id) : [...marcados, id]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {marcados.size > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {[...marcados].map((id) => (
            <span key={id} style={{
              display: "inline-flex", alignItems: "center", gap: 6, background: COLORS.verdePale, color: COLORS.verde,
              borderRadius: 99, padding: "4px 6px 4px 11px", fontSize: 12.5, fontWeight: 700,
            }}>
              {nomes.get(id) ?? "?"}
              {!disabled && (
                <button type="button" aria-label={`Tirar ${nomes.get(id)}`} onClick={() => alternar(id)}
                  style={{ border: "none", background: COLORS.verde, color: COLORS.branco, borderRadius: 99, width: 18, height: 18, cursor: "pointer", fontSize: 12, lineHeight: "18px", padding: 0 }}>×</button>
              )}
            </span>
          ))}
        </div>
      )}
      {!disabled && (
        <>
          <Input placeholder={placeholder} value={busca} onChange={(e) => setBusca(e.target.value)} />
          <div style={{ maxHeight: 170, overflowY: "auto", border: `1px solid ${COLORS.cinzaClaro}`, borderRadius: 8 }}>
            {lista.map((o) => (
              <button key={o.id} type="button" onClick={() => alternar(o.id)}
                style={{
                  display: "block", width: "100%", textAlign: "left", border: "none", borderBottom: `1px solid ${COLORS.cinzaClaro}`,
                  background: COLORS.branco, padding: "8px 12px", fontSize: 13, cursor: "pointer", color: COLORS.cinzaEscuro,
                }}>+ {o.nome}</button>
            ))}
            {lista.length === 0 && <div style={{ padding: "8px 12px", fontSize: 12.5, color: COLORS.cinza }}>Nada para mostrar.</div>}
          </div>
        </>
      )}
    </div>
  );
}

const Balao = ({ texto }) => (
  <div style={{ background: "#E5DDD5", borderRadius: 10, padding: 12 }}>
    <div style={{
      background: "#DCF8C6", borderRadius: 8, padding: "8px 10px", fontSize: 13.5, color: "#111",
      whiteSpace: "pre-wrap", overflowWrap: "anywhere", boxShadow: "0 1px 1px rgba(0,0,0,0.12)",
    }}>{texto || "—"}</div>
  </div>
);

const Campos = ({ campos, aoInserir, disabled }) => (
  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", fontSize: 12, color: COLORS.cinza }}>
    Campos:
    {campos.map((c) => (
      <button key={c} type="button" disabled={disabled} onClick={() => aoInserir(`{${c}}`)} title={DESCRICAO_CAMPOS[c] ?? ""}
        style={{
          fontFamily: "monospace", fontSize: 12, border: `1px solid ${COLORS.verdeClaro}`, background: COLORS.verdePale,
          color: COLORS.verde, borderRadius: 6, padding: "2px 7px", cursor: disabled ? "default" : "pointer",
        }}>{`{${c}}`}</button>
    ))}
  </div>
);

// ─── Editor de uma regra ────────────────────────────────────────────────────

const TEXTO_INICIAL = {
  pedido_recebido: "Olá! Aqui é da *CVC Hortifruit* 🍊\n\nRecebemos o seu pedido {pedido} para *{loja}*. Vamos conferir e já confirmamos.",
  pedido_confirmado: "Olá! Aqui é da *CVC Hortifruit* 🍊\n\nSeu pedido {pedido} para *{loja}* está confirmado, com entrega {entrega}.\n\n{itens}\n\nQualquer ajuste, é só responder esta mensagem.",
  pedido_cancelado: "Olá! Aqui é da *CVC Hortifruit*.\n\nO pedido {pedido} da *{loja}* foi cancelado. Qualquer dúvida, é só responder esta mensagem.",
  saiu_entrega: "Olá! Aqui é da *CVC Hortifruit* 🚚\n\nSeu pedido {pedido} saiu para entrega às {hora} e já está a caminho da *{loja}*. Até já!",
  entregue: "Olá! Aqui é da *CVC Hortifruit* ✅\n\nSeu pedido {pedido} foi entregue na *{loja}* às {hora}.\n\nObrigado pela preferência!",
  promotor_em_loja: "Olá! Aqui é da *CVC Hortifruit* 🍊\n\nNosso promotor *{promotor}* chegou na *{loja}* às {hora} para arrumar e repor a nossa mercadoria.",
  lembrete_vespera: "Olá! Aqui é da *CVC Hortifruit* 🍊\n\nAmanhã ({dia}) é dia do pedido da *{loja}*. Para pedir, é só tocar no link:\n{link}\n\nOu, se preferir, responda esta mensagem.",
  lembrete_atraso: "Olá! Aqui é da *CVC Hortifruit* 🍊\n\nNão recebemos o pedido de {dia} da *{loja}*. Vai precisar de mercadoria? Para pedir, é só tocar no link:\n{link}\n\nOu, se preferir, responda esta mensagem.",
};

function validar(r) {
  const d = r.destinatarios;
  if (!r.nome.trim()) return "Dê um nome para a regra.";
  if (!r.texto.trim()) return "Escreva a mensagem.";
  if (d.modo === "redes" && !d.redes?.length) return "Escolha pelo menos uma rede (ou mude para Todas as lojas).";
  if (d.modo === "lojas" && !d.lojas?.length) return "Escolha pelo menos uma loja (ou mude para Todas as lojas).";
  if (d.enviar_para === "ninguem" && !d.copia?.length) return "Sem cliente e sem número da equipe, a regra não manda para ninguém.";
  const c = r.condicoes;
  if (c.hora_inicio && c.hora_fim && c.hora_inicio > c.hora_fim) return "O horário de início é depois do fim.";
  if (Array.isArray(c.dias_semana) && c.dias_semana.length === 0) return "Escolha pelo menos um dia da semana.";
  return null;
}

function EditorRegra({ inicial, dados, pode, omni, aoSalvar, aoCancelar, aoExcluir, aoDuplicar }) {
  const [r, setR] = useState(() => structuredClone(inicial));
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  const [lojaTeste, setLojaTeste] = useState("");
  const [teste, setTeste] = useState(null);
  const g = GATILHOS[r.gatilho];
  const d = r.destinatarios;
  const c = r.condicoes;
  const tem = (cond) => g.condicoes.includes(cond);
  const mudaD = (campo, v) => setR((x) => ({ ...x, destinatarios: { ...x.destinatarios, [campo]: v } }));
  const mudaC = (campo, v) => setR((x) => ({ ...x, condicoes: { ...x.condicoes, [campo]: v } }));

  const redes = useMemo(() => (dados.redes ?? []).filter((x) => x.status !== "inativo")
    .map((x) => ({ id: x.id, nome: x.nome })).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")), [dados.redes]);
  const nomeRede = useMemo(() => new Map((dados.redes ?? []).map((x) => [x.id, x.nome])), [dados.redes]);
  const lojas = useMemo(() => (dados.lojas ?? []).filter((x) => x.status !== "inativo")
    .map((x) => ({ id: x.id, redeId: x.redeId, nome: `${nomeRede.get(x.redeId) ?? ""} — ${x.nome}` }))
    .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")), [dados.lojas, nomeRede]);
  const produtos = useMemo(() => (dados.produtos ?? []).map((x) => ({ id: x.id, nome: x.nome }))
    .sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR")), [dados.produtos]);
  const dias = Array.isArray(c.dias_semana) ? c.dias_semana.map(Number) : [0, 1, 2, 3, 4, 5, 6];

  function trocarGatilho(gatilho) {
    setR((x) => {
      const permitidas = GATILHOS[gatilho].condicoes;
      const condicoes = Object.fromEntries(Object.entries(x.condicoes).filter(([k]) =>
        permitidas.includes(k) || (permitidas.includes("horario") && (k === "hora_inicio" || k === "hora_fim"))));
      const textoPadrao = Object.values(TEXTO_INICIAL).includes(x.texto) || !x.texto.trim();
      return { ...x, gatilho, condicoes, texto: textoPadrao ? TEXTO_INICIAL[gatilho] : x.texto };
    });
  }

  async function salvar() {
    const problema = validar(r);
    if (problema) { setErro(problema); return; }
    setSalvando(true);
    setErro("");
    try {
      aoSalvar(await salvarRegra(r));
    } catch (e) {
      setErro(e.message);
    } finally {
      setSalvando(false);
    }
  }

  async function testar(lojaId) {
    setLojaTeste(lojaId);
    setTeste(null);
    if (!lojaId || !r.id) return;
    try {
      setTeste(await previaRegra(r.id, lojaId, Object.fromEntries(g.campos.map((k) => [k, EXEMPLO_CAMPOS[k]])
        .filter(([k]) => !["loja", "rede", "nome_loja"].includes(k)))));
    } catch (e) {
      setTeste({ erro: e.message });
    }
  }

  const previa = preencherMensagem(r.texto, Object.fromEntries(g.campos.map((k) => [k, EXEMPLO_CAMPOS[k]])));
  const problemasMeta = omni ? modeloMeta(r.texto, g.campos, `cc_${r.gatilho}`).problemas : [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, alignItems: "end" }}>
        <Input label="Nome da regra" placeholder="Ex.: Pedido confirmado — PETROX" value={r.nome} disabled={!pode}
          onChange={(e) => setR((x) => ({ ...x, nome: e.target.value }))} />
        <Select label="Quando" value={r.gatilho} disabled={!pode} onChange={(e) => trocarGatilho(e.target.value)}
          options={Object.entries(GATILHOS).map(([value, x]) => ({ value, label: x.rotulo }))} />
        <label style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 13.5, fontWeight: 600, color: COLORS.cinzaEscuro, paddingBottom: 8 }}>
          <Chave ligado={r.ativo} disabled={!pode} rotulo="Regra ligada" aoMudar={(v) => setR((x) => ({ ...x, ativo: v }))} />
          {r.ativo ? "Ligada" : "Desligada"}
        </label>
      </div>
      <div style={{ fontSize: 12.5, color: COLORS.cinza, marginTop: -8 }}>{g.quando}</div>

      <Secao titulo="Para quem" sub="Quais lojas entram na regra e para que telefone vai.">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {[["todas", "Todas as lojas"], ["redes", "Só estas redes"], ["lojas", "Só estas lojas"]].map(([v, rot]) => (
            <Opcao key={v} marcado={d.modo === v} disabled={!pode} onClick={() => mudaD("modo", v)}>{rot}</Opcao>
          ))}
        </div>
        {d.modo === "redes" && (
          <SeletorMultiplo opcoes={redes} selecionados={d.redes} disabled={!pode} placeholder="Buscar rede…" aoMudar={(v) => mudaD("redes", v)} />
        )}
        {d.modo === "lojas" && (
          <SeletorMultiplo opcoes={lojas} selecionados={d.lojas} disabled={!pode} placeholder="Buscar loja…" aoMudar={(v) => mudaD("lojas", v)} />
        )}
        {d.modo !== "lojas" && (
          <details open={d.excluir?.length > 0}>
            <summary style={{ cursor: "pointer", fontSize: 13, fontWeight: 600, color: COLORS.cinzaEscuro }}>
              Menos estas lojas {d.excluir?.length ? `(${d.excluir.length})` : ""}
            </summary>
            <div style={{ marginTop: 8 }}>
              <SeletorMultiplo disabled={!pode} placeholder="Buscar loja para tirar…" selecionados={d.excluir} aoMudar={(v) => mudaD("excluir", v)}
                opcoes={d.modo === "redes" ? lojas.filter((x) => d.redes?.includes(x.redeId) || d.excluir?.includes(x.id)) : lojas} />
            </div>
          </details>
        )}
        <Select label="Mandar para" value={d.enviar_para ?? "loja"} disabled={!pode} onChange={(e) => mudaD("enviar_para", e.target.value)}
          options={[
            { value: "loja", label: "Telefone da loja (ou o da rede, se a loja não tiver)" },
            { value: "rede", label: "Telefone da rede" },
            { value: "ambos", label: "Telefone da loja e o da rede" },
            { value: "ninguem", label: "Nenhum cliente — só a equipe em cópia" },
          ]} />
        <Input label="Cópia para a equipe (números separados por vírgula)" placeholder="(79) 98888-7777, (79) 97777-6666"
          disabled={!pode} value={(d.copia ?? []).join(", ")}
          onChange={(e) => mudaD("copia", e.target.value.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean))} />
        <div style={{ fontSize: 12, color: COLORS.cinza, marginTop: -4 }}>
          Clientes só recebem depois de responder SIM ao convite. Os números em cópia (da equipe) recebem sempre.
        </div>
      </Secao>

      <Secao titulo="Condições" sub="A mensagem só sai se todas forem verdadeiras. Em branco = sem restrição.">
        {tem("dias_semana") && (
          <div>
            <Rotulo>Dias da semana</Rotulo>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {DIAS.map((rot, i) => (
                <Opcao key={rot} marcado={dias.includes(i)} disabled={!pode}
                  onClick={() => mudaC("dias_semana", dias.includes(i) ? dias.filter((x) => x !== i) : [...dias, i].sort())}>{rot}</Opcao>
              ))}
            </div>
          </div>
        )}
        {tem("horario") && (
          <div>
            <Rotulo>Horário (de Aracaju)</Rotulo>
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <div style={{ width: 130 }}><Input type="time" aria-label="Das" value={c.hora_inicio ?? ""} disabled={!pode} onChange={(e) => mudaC("hora_inicio", e.target.value)} /></div>
              <span style={{ fontSize: 13, color: COLORS.cinza }}>até</span>
              <div style={{ width: 130 }}><Input type="time" aria-label="Até" value={c.hora_fim ?? ""} disabled={!pode} onChange={(e) => mudaC("hora_fim", e.target.value)} /></div>
            </div>
            <div style={{ fontSize: 12, color: COLORS.cinza, marginTop: 4 }}>Fora do horário a mensagem não sai (não fica guardada para depois).</div>
          </div>
        )}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12 }}>
          {tem("origem") && (
            <Select label="Origem do pedido" value={c.origem ?? "todos"} disabled={!pode} onChange={(e) => mudaC("origem", e.target.value)}
              options={[
                { value: "todos", label: "Todos os pedidos" },
                { value: "link", label: "Só os que o cliente fez pelo link" },
                { value: "equipe", label: "Só os lançados pela equipe" },
              ]} />
          )}
          {tem("valor_minimo") && (
            <Input label="Valor mínimo do pedido (R$)" type="number" min={0} step="0.01" value={c.valor_minimo ?? ""} disabled={!pode}
              onChange={(e) => mudaC("valor_minimo", e.target.value === "" ? "" : Number(e.target.value))} />
          )}
          {tem("kg_minimo") && (
            <Input label="Quilos mínimos do pedido" type="number" min={0} value={c.kg_minimo ?? ""} disabled={!pode}
              onChange={(e) => mudaC("kg_minimo", e.target.value === "" ? "" : Number(e.target.value))} />
          )}
          {tem("janela_horas") && (
            <Input label="Só se aconteceu há no máximo (horas)" type="number" min={1} max={72} value={c.janela_horas ?? ""} disabled={!pode}
              onChange={(e) => mudaC("janela_horas", e.target.value === "" ? "" : Number(e.target.value))} />
          )}
        </div>
        {tem("janela_horas") && (
          <div style={{ fontSize: 12, color: COLORS.cinza, marginTop: -4 }}>
            O app funciona sem internet: um registro pode subir horas depois. A janela evita mandar “saiu para entrega” de manhã cedo à noite.
          </div>
        )}
        {tem("produtos") && (
          <div>
            <Rotulo>Só se o pedido tiver algum destes produtos</Rotulo>
            <SeletorMultiplo opcoes={produtos} selecionados={c.produtos} disabled={!pode} placeholder="Buscar produto…" aoMudar={(v) => mudaC("produtos", v)} />
          </div>
        )}
        {tem("incluir_irregular") && (
          <label style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 13, color: COLORS.cinzaEscuro }}>
            <Chave ligado={Boolean(c.incluir_irregular)} disabled={!pode} rotulo="Incluir ritmo irregular" aoMudar={(v) => mudaC("incluir_irregular", v)} />
            Lembrar também quem tem ritmo irregular (o dia esperado é menos certo)
          </label>
        )}
      </Secao>

      <Secao titulo="Mensagem" sub="Os campos entre chaves são preenchidos na hora. *negrito* como no WhatsApp.">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 16 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <textarea value={r.texto} disabled={!pode} rows={9} aria-label="Texto da mensagem"
              onChange={(e) => setR((x) => ({ ...x, texto: e.target.value }))}
              style={{
                width: "100%", border: `1.5px solid ${COLORS.cinzaClaro}`, borderRadius: 8, padding: "9px 12px",
                fontSize: 13.5, fontFamily: "inherit", resize: "vertical", color: COLORS.cinzaEscuro, boxSizing: "border-box",
              }} />
            <Campos campos={g.campos} disabled={!pode} aoInserir={(t) => setR((x) => ({ ...x, texto: `${x.texto}${t}` }))} />
            {omni && problemasMeta.map((p) => <div key={p} style={{ fontSize: 12.5, color: COLORS.vermelho }}>⚠ {p}</div>)}
            {omni && (
              <div style={{ fontSize: 12, color: COLORS.cinza }}>
                API oficial: este texto vira um modelo que a Meta precisa aprovar (Modelos da Meta → Enviar). Mudou o texto,
                vai de novo para aprovação; até lá continua saindo o texto aprovado antes. Cada mensagem custa cerca de R$ 0,035.
                A lista de itens vai numa linha só.
              </div>
            )}
          </div>
          <div>
            <Rotulo>Como chega (exemplo)</Rotulo>
            <Balao texto={previa} />
          </div>
        </div>
      </Secao>

      {r.id && (
        <Secao titulo="Testar com uma loja" sub="Mostra se a regra vale para a loja agora (para quem e o dia/horário) e o texto — sem mandar nada.">
          <Select value={lojaTeste} onChange={(e) => testar(e.target.value)}
            options={[{ value: "", label: "Escolha uma loja…" }, ...lojas.map((x) => ({ value: x.id, label: x.nome }))]} />
          {teste?.erro && <Aviso cor={COLORS.vermelho} fundo="#FFEBEE">{teste.erro}</Aviso>}
          {teste && !teste.erro && (teste.casa ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <Aviso cor={COLORS.verde} fundo={COLORS.verdePale}>
                Vale para esta loja agora{teste.envios.length ? ":" : ", mas não há para quem mandar (sem telefone)."}
                {teste.envios.map((e, i) => <div key={i}>• {e.para}: {telefoneBonito(e.destino)}</div>)}
              </Aviso>
              {teste.envios[0] && <Balao texto={teste.envios[0].texto} />}
              <div style={{ fontSize: 12, color: COLORS.cinza }}>
                Se outra regra do mesmo gatilho estiver acima e também valer, é ela que sai. Condições do pedido (valor, quilos, produtos, origem) são conferidas no pedido de verdade.
              </div>
            </div>
          ) : (
            <Aviso>Não vale para esta loja agora (fora da lista, do dia ou do horário). Mudanças não salvas não entram no teste.</Aviso>
          ))}
        </Secao>
      )}

      {erro && <Aviso cor={COLORS.vermelho} fundo="#FFEBEE">{erro}</Aviso>}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        {pode && <Btn icon="check" onClick={salvar} disabled={salvando}>{salvando ? "Salvando…" : "Salvar regra"}</Btn>}
        <Btn variant="secondary" onClick={aoCancelar}>{pode ? "Cancelar" : "Voltar"}</Btn>
        {pode && r.id && <Btn variant="ghost" onClick={() => aoDuplicar(r)}>Duplicar</Btn>}
        {pode && r.id && (
          <Btn variant="danger" icon="trash" style={{ marginLeft: "auto" }}
            onClick={() => { if (window.confirm(`Excluir a regra “${r.nome}”?`)) aoExcluir(r.id); }}>Excluir</Btn>
        )}
      </div>
    </div>
  );
}

// ─── Lista de regras ────────────────────────────────────────────────────────

const BotaoSeta = ({ children, onClick, disabled, rotulo }) => (
  <button type="button" onClick={onClick} disabled={disabled} aria-label={rotulo} title={rotulo}
    style={{
      width: 30, height: 30, borderRadius: 8, border: `1px solid ${COLORS.cinzaClaro}`, background: COLORS.branco,
      color: COLORS.cinzaEscuro, cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.35 : 1, fontSize: 14,
    }}>{children}</button>
);

export function RegrasWhatsapp({ regras, setRegras, dados, pode, omni = false, aoErro }) {
  const [editando, setEditando] = useState(null);

  const nomes = useMemo(() => {
    const redes = new Map((dados.redes ?? []).map((x) => [x.id, x.nome]));
    return {
      redes,
      lojas: new Map((dados.lojas ?? []).map((x) => [x.id, `${redes.get(x.redeId) ?? ""} — ${x.nome}`])),
      produtos: new Map((dados.produtos ?? []).map((x) => [x.id, x.nome])),
    };
  }, [dados]);

  const porGatilho = useMemo(() => {
    const m = new Map(Object.keys(GATILHOS).map((g) => [g, []]));
    for (const r of regras) m.get(r.gatilho)?.push(r);
    return m;
  }, [regras]);

  async function alternar(regra, ativo) {
    setRegras((rs) => rs.map((x) => (x.id === regra.id ? { ...x, ativo } : x)));
    try {
      await salvarRegra({ ...regra, ativo });
    } catch (e) {
      setRegras((rs) => rs.map((x) => (x.id === regra.id ? { ...x, ativo: !ativo } : x)));
      aoErro(e.message);
    }
  }

  async function mover(gatilho, indice, direcao) {
    const grupo = [...porGatilho.get(gatilho)];
    const [r] = grupo.splice(indice, 1);
    grupo.splice(indice + direcao, 0, r);
    const ids = grupo.map((x) => x.id);
    // Ordem global: os grupos ficam onde estão; dentro do grupo, a nova ordem.
    const todos = Object.keys(GATILHOS).flatMap((g) => (g === gatilho ? ids : porGatilho.get(g).map((x) => x.id)));
    setRegras((rs) => todos.map((id, i) => ({ ...rs.find((x) => x.id === id), ordem: (i + 1) * 10 })));
    try {
      await ordenarRegras(todos);
    } catch (e) {
      aoErro(e.message);
    }
  }

  if (editando) {
    return (
      <Card>
        <Titulo sub="Quando, para quem, em que condições e o que dizer.">
          {editando.id ? `Editar regra: ${editando.nome}` : "Nova regra"}
        </Titulo>
        <EditorRegra key={editando.id ?? editando.chave} inicial={editando} dados={dados} pode={pode} omni={omni}
          aoCancelar={() => setEditando(null)}
          aoSalvar={(salva) => {
            setRegras((rs) => (rs.some((x) => x.id === salva.id) ? rs.map((x) => (x.id === salva.id ? salva : x)) : [...rs, salva]));
            setEditando(null);
          }}
          aoDuplicar={(r) => setEditando({ ...structuredClone(r), id: null, nome: `${r.nome} (cópia)`, ordem: (r.ordem ?? 0) + 1, chave: Date.now() })}
          aoExcluir={async (id) => {
            try {
              await excluirRegra(id);
              setRegras((rs) => rs.filter((x) => x.id !== id));
              setEditando(null);
            } catch (e) {
              aoErro(e.message);
            }
          }} />
      </Card>
    );
  }

  return (
    <Card>
      <Titulo
        sub="Cada regra diz quando mandar, para quem, em que condições e o texto. Em cada acontecimento vale a primeira regra ligada que se encaixar, de cima para baixo — ponha as específicas (uma rede, pedido grande) acima da geral."
        acao={pode && <Btn icon="plus" onClick={() => setEditando({ ...regraNova(), texto: TEXTO_INICIAL.pedido_confirmado, chave: Date.now() })}>Nova regra</Btn>}>
        Regras de envio
      </Titulo>
      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        {[...porGatilho.entries()].map(([gatilho, grupo]) => (
          <div key={gatilho}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
              <strong style={{ fontSize: 13.5, color: COLORS.cinzaEscuro }}>{GATILHOS[gatilho].rotulo}</strong>
              <span style={{ fontSize: 12, color: COLORS.cinza, flex: "1 1 200px" }}>{GATILHOS[gatilho].quando}</span>
              {pode && (
                <button type="button" onClick={() => setEditando({ ...regraNova(gatilho), texto: TEXTO_INICIAL[gatilho], chave: Date.now() })}
                  style={{ background: "none", border: "none", color: COLORS.verde, fontWeight: 700, fontSize: 12.5, cursor: "pointer" }}>+ regra</button>
              )}
            </div>
            {grupo.length === 0 && (
              <div style={{ fontSize: 12.5, color: COLORS.cinza, border: `1px dashed ${COLORS.cinzaClaro}`, borderRadius: 10, padding: "9px 12px" }}>
                Nenhuma regra: este acontecimento não manda mensagem.
              </div>
            )}
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {grupo.map((r, i) => {
                const resumo = resumoRegra(r, nomes);
                return (
                  <div key={r.id} onClick={() => setEditando(r)} role="button" tabIndex={0}
                    onKeyDown={(e) => { if (e.key === "Enter") setEditando(r); }}
                    style={{
                      display: "flex", gap: 12, alignItems: "center", border: `1px solid ${COLORS.cinzaClaro}`, borderRadius: 10,
                      padding: "10px 12px", background: r.ativo ? COLORS.branco : COLORS.creme, cursor: "pointer",
                    }}>
                    <Chave ligado={r.ativo} disabled={!pode} rotulo={`${r.nome}: ${r.ativo ? "ligada" : "desligada"}`} aoMudar={(v) => alternar(r, v)} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <strong style={{ fontSize: 13.5, color: r.ativo ? COLORS.cinzaEscuro : COLORS.cinza }}>{r.nome}</strong>
                        {grupo.length > 1 && <Chip cor={COLORS.cinzaEscuro} fundo={COLORS.cinzaClaro}>{i + 1}ª</Chip>}
                      </div>
                      <div style={{ fontSize: 12, color: COLORS.cinza, marginTop: 2 }}>Para: {resumo.para}</div>
                      {resumo.se && <div style={{ fontSize: 12, color: COLORS.cinza }}>Se: {resumo.se}</div>}
                      {omni && <div style={{ marginTop: 4 }}><ChipModelo r={r} /></div>}
                    </div>
                    {pode && grupo.length > 1 && (
                      <div style={{ display: "flex", flexDirection: "column", gap: 4 }} onClick={(e) => e.stopPropagation()}>
                        <BotaoSeta rotulo="Subir" disabled={i === 0} onClick={() => mover(gatilho, i, -1)}>↑</BotaoSeta>
                        <BotaoSeta rotulo="Descer" disabled={i === grupo.length - 1} onClick={() => mover(gatilho, i, 1)}>↓</BotaoSeta>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      {!pode && <div style={{ fontSize: 12.5, color: COLORS.cinza, marginTop: 12 }}>Só o sócio master cria e muda regras.</div>}
    </Card>
  );
}

// ─── Convite e respostas ────────────────────────────────────────────────────

export function MensagensPermissao({ config, aoSalvar }) {
  const [textos, setTextos] = useState(() => Object.fromEntries(MENSAGENS_PERMISSAO.map((m) => [m.tipo, config.mensagens?.[m.tipo]?.texto ?? ""])));
  const [salvando, setSalvando] = useState(false);
  const [retorno, setRetorno] = useState(null);
  const pode = config.podeEditar;
  const original = Object.fromEntries(MENSAGENS_PERMISSAO.map((m) => [m.tipo, config.mensagens?.[m.tipo]?.texto ?? ""]));
  const mudou = MENSAGENS_PERMISSAO.some((m) => textos[m.tipo] !== original[m.tipo]);

  async function salvar() {
    setSalvando(true);
    setRetorno(null);
    try {
      const novo = await salvarConfig({ mensagens: Object.fromEntries(MENSAGENS_PERMISSAO.map((m) => [m.tipo, { texto: textos[m.tipo] }])) });
      aoSalvar(novo);
      avisarConfigAgente(novo);
      setRetorno({ ok: true, texto: "Textos salvos." });
    } catch (e) {
      setRetorno({ ok: false, texto: e.message });
    } finally {
      setSalvando(false);
    }
  }

  return (
    <Card>
      <Titulo sub={config.provedor === "omni"
        ? "A primeira mensagem para cada cliente pede permissão; nenhuma regra manda nada a ele antes do SIM. Na API oficial, o convite é um modelo com os botões “Sim, quero receber” e “Não quero” (mudou o texto, vai de novo para a Meta); as respostas ao SIM e ao NÃO saem como texto livre."
        : "A primeira mensagem para cada cliente pede permissão; nenhuma regra manda nada a ele antes do SIM. Estes textos não se desligam."}>
        Convite e respostas
      </Titulo>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        {MENSAGENS_PERMISSAO.map((m) => (
          <details key={m.tipo} style={{ border: `1px solid ${COLORS.cinzaClaro}`, borderRadius: 12, padding: "12px 14px" }}>
            <summary style={{ cursor: "pointer", display: "flex", gap: 10, alignItems: "center" }}>
              <span style={{ flex: 1 }}>
                <strong style={{ fontSize: 14, color: COLORS.cinzaEscuro }}>{m.titulo}</strong>
                <span style={{ display: "block", fontSize: 12.5, color: COLORS.cinza }}>{m.quando}</span>
              </span>
              <span style={{ fontSize: 12, color: COLORS.verde, fontWeight: 700 }}>Editar ▾</span>
            </summary>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 16, marginTop: 12 }}>
              <div>
                <textarea value={textos[m.tipo]} disabled={!pode} rows={8} aria-label={m.titulo}
                  onChange={(e) => setTextos((t) => ({ ...t, [m.tipo]: e.target.value }))}
                  style={{
                    width: "100%", border: `1.5px solid ${COLORS.cinzaClaro}`, borderRadius: 8, padding: "9px 12px",
                    fontSize: 13.5, fontFamily: "inherit", resize: "vertical", color: COLORS.cinzaEscuro, boxSizing: "border-box",
                  }} />
                {pode && textos[m.tipo] !== config.padroes?.[m.tipo]?.texto && (
                  <button type="button" onClick={() => setTextos((t) => ({ ...t, [m.tipo]: config.padroes?.[m.tipo]?.texto ?? "" }))}
                    style={{ background: "none", border: "none", color: COLORS.verde, fontWeight: 700, fontSize: 12.5, cursor: "pointer", padding: 0 }}>
                    Restaurar texto padrão
                  </button>
                )}
              </div>
              <Balao texto={preencherMensagem(textos[m.tipo])} />
            </div>
          </details>
        ))}
      </div>
      {pode && (
        <div style={{ display: "flex", gap: 10, alignItems: "center", marginTop: 12 }}>
          <Btn icon="check" onClick={salvar} disabled={salvando || !mudou}>{salvando ? "Salvando…" : "Salvar textos"}</Btn>
          {mudou && <span style={{ fontSize: 12.5, color: COLORS.laranjaEscuro }}>Há mudanças não salvas.</span>}
        </div>
      )}
      {retorno && <div style={{ marginTop: 12 }}><Aviso cor={retorno.ok ? COLORS.verde : COLORS.vermelho} fundo={retorno.ok ? COLORS.verdePale : "#FFEBEE"}>{retorno.texto}</Aviso></div>}
    </Card>
  );
}

// ─── Modelos da Meta (API oficial) ──────────────────────────────────────────

export function ModelosMeta({ config, regras, pode, aoAtualizar }) {
  const [estado, setEstado] = useState({ carregando: false, retorno: null });
  const meta = config.meta ?? {};
  const convite = meta.convite ?? {};
  const situacoes = regras.map((r) => ({ r, ...situacaoModelo(r) }));
  const conta = (st) => situacoes.filter((x) => x.r.ativo && x.status === st).length;
  const problemas = situacoes.filter((x) => x.r.ativo && ["REJECTED", "INVALIDO", "ERRO", "PAUSED", "DISABLED"].includes(x.status));
  const conviteSt = STATUS_MODELO[convite.atual?.status] ?? (convite.aprovado ? STATUS_MODELO.APPROVED : STATUS_MODELO.NOVO);

  async function sincronizar() {
    setEstado({ carregando: true, retorno: null });
    try {
      const r = await sincronizarModelosMeta();
      setEstado({ carregando: false, retorno: { ok: true, texto:
        `${r.criados} modelo(s) enviado(s) para aprovação agora · ${r.aprovados} aprovado(s) · ${r.pendentes} em análise`
        + (r.reprovados ? ` · ${r.reprovados} reprovado(s)` : "") + (r.invalidos + r.erros ? ` · ${r.invalidos + r.erros} com problema` : "") } });
      aoAtualizar();
    } catch (e) {
      setEstado({ carregando: false, retorno: { ok: false, texto: e.message } });
    }
  }

  return (
    <Card>
      <Titulo sub="Na API oficial, o que o agente manda primeiro (convite, avisos, lembretes) só sai como modelo aprovado pela Meta. O texto de cada regra vira um modelo; envie para aprovação aqui. A aprovação costuma levar de minutos a algumas horas."
        acao={pode && <Btn icon="sync" onClick={sincronizar} disabled={estado.carregando}>{estado.carregando ? "Enviando…" : "Enviar para a Meta e atualizar"}</Btn>}>
        Modelos da Meta
      </Titulo>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10, marginBottom: 12 }}>
        {[["APPROVED", "Aprovados"], ["PENDING", "Em análise"], ["NOVO", "A enviar"], ["REJECTED", "Reprovados"]].map(([st, rot]) => (
          <div key={st} style={{ border: `1px solid ${COLORS.cinzaClaro}`, borderRadius: 10, padding: "10px 12px" }}>
            <div style={{ fontSize: 12, color: COLORS.cinza }}>{rot} (regras ligadas)</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: STATUS_MODELO[st].cor }}>{conta(st)}</div>
          </div>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13, color: COLORS.cinzaEscuro, marginBottom: 8 }}>
        Convite (com os botões “Sim, quero receber” / “Não quero”): <Chip cor={conviteSt.cor} fundo={conviteSt.fundo}>{conviteSt.rotulo}</Chip>
        {!convite.aprovado && <span style={{ fontSize: 12, color: COLORS.vermelho }}>sem o convite aprovado, nenhum cliente novo recebe nada</span>}
      </div>
      {problemas.length > 0 && (
        <Aviso cor={COLORS.vermelho} fundo="#FFEBEE">
          {problemas.map((x) => <div key={x.r.id}><strong>{x.r.nome}:</strong> {STATUS_MODELO[x.status].rotulo}{x.motivo ? ` — ${x.motivo}` : ""}</div>)}
        </Aviso>
      )}
      <div style={{ fontSize: 12, color: COLORS.cinza, marginTop: 8 }}>
        {meta.waba ? `Conta do WhatsApp (WABA): ${meta.waba}` : "Ainda não sincronizado."}
        {meta.sincronizadoEm ? ` · atualizado em ${new Date(meta.sincronizadoEm).toLocaleString("pt-BR")}` : ""}
        {" "}· O status também é atualizado sozinho todo dia, antes dos lembretes. Custo da Meta: cerca de R$ 0,035 por mensagem de utilidade entregue (tabela de 26/10/2026).
      </div>
      {estado.retorno && <div style={{ marginTop: 10 }}><Aviso cor={estado.retorno.ok ? COLORS.verde : COLORS.vermelho} fundo={estado.retorno.ok ? COLORS.verdePale : "#FFEBEE"}>{estado.retorno.texto}</Aviso></div>}
    </Card>
  );
}
