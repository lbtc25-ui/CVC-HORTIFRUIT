import { useEffect, useState } from "react";

import { Btn, Icon, Input, Modal, Select } from "./ui";
import { supabase, supabaseConfigurado } from "../lib/supabase";
import { COLORS } from "../lib/tema";

/**
 * Sininho da Programação de pagamentos — escolhe quando e como chegam os
 * avisos de pagamento no celular (ntfy):
 *   • o aviso de pagamento novo (liga/desliga, som e tópico);
 *   • quantos avisos de contas a vencer quiser, cada um com nome, dias da
 *     semana, hora, quais contas (antecedência), vencidas, som e tópico.
 * Grava no banco (migracao-82 e migracao-83) — vale para todos os celulares
 * inscritos, não só para este aparelho.
 */

const DIAS = [
  { valor: 1, rotulo: "Seg" }, { valor: 2, rotulo: "Ter" }, { valor: 3, rotulo: "Qua" }, { valor: 4, rotulo: "Qui" },
  { valor: 5, rotulo: "Sex" }, { valor: 6, rotulo: "Sáb" }, { valor: 0, rotulo: "Dom" },
];
const ATALHOS = [
  { rotulo: "Todo dia", dias: [0, 1, 2, 3, 4, 5, 6] },
  { rotulo: "Seg a sex", dias: [1, 2, 3, 4, 5] },
  { rotulo: "Seg a sáb", dias: [1, 2, 3, 4, 5, 6] },
];
const HORAS = Array.from({ length: 18 }, (_, i) => i + 5).map((h) => ({ value: String(h), label: `${String(h).padStart(2, "0")}:00` }));
const ANTECEDENCIA = [
  { value: "0", label: "Só o que vence no dia" },
  { value: "1", label: "O que vence hoje e amanhã" },
  { value: "2", label: "O que vence nos próximos 2 dias" },
  { value: "3", label: "O que vence nos próximos 3 dias" },
  { value: "5", label: "O que vence nos próximos 5 dias" },
  { value: "7", label: "O que vence na próxima semana (7 dias)" },
  { value: "15", label: "O que vence nos próximos 15 dias" },
  { value: "30", label: "O que vence no próximo mês (30 dias)" },
];
const SONS = [
  { value: "2", label: "Silencioso — chega sem tocar" },
  { value: "3", label: "Normal — toca como uma mensagem" },
  { value: "4", label: "Alto — toca e aparece no alto da tela" },
  { value: "5", label: "Urgente — toca forte e insiste" },
];
const SOM_CURTO = { 1: "silencioso", 2: "silencioso", 3: "som normal", 4: "som alto", 5: "urgente" };

const AVISO_NOVO = { nome: "", ativo: true, dias_semana: [0, 1, 2, 3, 4, 5, 6], hora: 7, dias_antes: 0, incluir_vencidas: true, topico: "", prioridade: 4 };

const semMigracao = (erro) => /avisos_pagamentos|Could not find the function|does not exist/i.test(String(erro?.message ?? erro));
const textoErro = (e) => String(e?.message ?? e);

const Chave = ({ ligado, aoMudar, titulo, texto }) => (
  <label style={{ display: "flex", gap: 12, alignItems: "flex-start", cursor: "pointer", padding: "10px 0" }}>
    <input type="checkbox" checked={ligado} onChange={(e) => aoMudar(e.target.checked)} style={{ width: 20, height: 20, marginTop: 1, accentColor: COLORS.verde, flexShrink: 0 }} />
    <span>
      <span style={{ display: "block", fontSize: 14, fontWeight: 600, color: COLORS.cinzaEscuro }}>{titulo}</span>
      {texto && <span style={{ display: "block", fontSize: 12.5, color: COLORS.cinza, lineHeight: 1.45, marginTop: 2 }}>{texto}</span>}
    </span>
  </label>
);

const Bolinha = ({ ativo, children, onClick }) => (
  <button type="button" onClick={onClick} aria-pressed={ativo} style={{
    minWidth: 46, padding: "8px 0", borderRadius: 20, fontSize: 13, fontWeight: 700, cursor: "pointer",
    border: `1.5px solid ${ativo ? COLORS.verde : COLORS.cinzaClaro}`,
    background: ativo ? COLORS.verde : COLORS.branco, color: ativo ? COLORS.branco : COLORS.cinzaEscuro,
  }}>
    {children}
  </button>
);

const Titulo = ({ children }) => (
  <h3 style={{ margin: "20px 0 6px", fontSize: 13, color: COLORS.cinza, textTransform: "uppercase", letterSpacing: 0.5 }}>{children}</h3>
);

const Amarelo = ({ children }) => (
  <div role="alert" style={{ background: "#FFF3CD", color: "#856404", borderRadius: 8, padding: "9px 12px", fontSize: 13, lineHeight: 1.45, marginTop: 10 }}>
    {children}
  </div>
);

const BotaoPequeno = ({ children, onClick, cor = COLORS.cinzaEscuro, disabled }) => (
  <button type="button" onClick={onClick} disabled={disabled} style={{
    background: COLORS.branco, border: `1.5px solid ${COLORS.cinzaClaro}`, borderRadius: 7, padding: "6px 11px",
    fontSize: 12.5, fontWeight: 600, color: cor, cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.55 : 1,
  }}>
    {children}
  </button>
);

/** Frase simples do que o aviso faz, para conferir de relance. */
function descrever(a) {
  if (!a.dias_semana.length) return "Nenhum dia marcado — este aviso não vai chegar.";
  const dias = a.dias_semana.length === 7 ? "Todo dia"
    : DIAS.filter((d) => a.dias_semana.includes(d.valor)).map((d, i) => (i ? d.rotulo.toLowerCase() : d.rotulo)).join(", ");
  const quais = ANTECEDENCIA.find((x) => x.value === String(a.dias_antes))?.label.toLowerCase() ?? `o que vence nos próximos ${a.dias_antes} dias`;
  return `${dias}, às ${String(a.hora).padStart(2, "0")}h: ${quais}${a.incluir_vencidas ? ", mais as já vencidas sem pagar" : ""}.`;
}

const ComoChega = ({ topico, prioridade, geral }) => (
  <>{SOM_CURTO[prioridade] ?? "som alto"} · tópico <strong>{(topico ?? "").trim() || geral || "dos pedidos"}</strong></>
);

const CamposComoReceber = ({ valor, mudar, geral }) => (
  <>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12, marginTop: 8 }}>
      <Select label="Som do aviso" value={String(valor.prioridade)} options={SONS} onChange={(e) => mudar({ prioridade: Number(e.target.value) })} />
      <Input label="Tópico do ntfy (opcional)" placeholder={geral ? `vazio = ${geral}` : "ex.: cvc-pagamentos-k3x9"}
        value={valor.topico ?? ""} onChange={(e) => mudar({ topico: e.target.value.replace(/\s/g, "") })} />
    </div>
    <p style={{ margin: "6px 0 0", fontSize: 12, color: COLORS.cinza, lineHeight: 1.5 }}>
      Vazio usa o mesmo tópico dos pedidos. Para só algumas pessoas receberem, invente um tópico difícil de adivinhar
      e inscreva só os celulares delas (no ntfy, toque em + e digite o tópico).
    </p>
  </>
);

// ─── Formulário de um aviso de contas a vencer ──────────────────────────────

function EditarAviso({ inicial, geral, aoGravar, aoCancelar }) {
  const [a, setA] = useState(inicial);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState(null);
  const mudar = (campos) => { setA((x) => ({ ...x, ...campos })); setErro(null); };
  const alternarDia = (d) => mudar({ dias_semana: a.dias_semana.includes(d) ? a.dias_semana.filter((x) => x !== d) : [...a.dias_semana, d] });
  const igual = (x, y) => x.length === y.length && x.every((v) => y.includes(v));
  const opcoesAntes = ANTECEDENCIA.some((x) => x.value === String(a.dias_antes))
    ? ANTECEDENCIA : [...ANTECEDENCIA, { value: String(a.dias_antes), label: `Próximos ${a.dias_antes} dias` }];

  const gravar = async () => {
    if (!a.dias_semana.length) { setErro("Marque pelo menos um dia da semana."); return; }
    setOcupado(true);
    const { data, error } = await supabase.rpc("avisos_pagamentos_regra_salvar", {
      p: {
        id: a.id ?? null, nome: (a.nome ?? "").trim(), ativo: a.ativo, dias_semana: a.dias_semana, hora: Number(a.hora),
        dias_antes: Number(a.dias_antes), incluir_vencidas: a.incluir_vencidas, topico: (a.topico ?? "").trim(), prioridade: Number(a.prioridade),
      },
    });
    setOcupado(false);
    if (error) setErro(textoErro(error));
    else aoGravar(data, a.id ? "Aviso alterado." : "Aviso cadastrado.");
  };

  return (
    <div>
      <Titulo>{a.id ? "Alterar aviso" : "Novo aviso"}</Titulo>
      <Input label="Nome do aviso (opcional)" placeholder="ex.: Contas de amanhã" value={a.nome ?? ""} onChange={(e) => mudar({ nome: e.target.value })} />

      <div style={{ fontSize: 13, fontWeight: 600, color: COLORS.cinzaEscuro, margin: "14px 0 8px" }}>Em quais dias</div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {DIAS.map((d) => <Bolinha key={d.valor} ativo={a.dias_semana.includes(d.valor)} onClick={() => alternarDia(d.valor)}>{d.rotulo}</Bolinha>)}
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
        {ATALHOS.map((x) => (
          <button key={x.rotulo} type="button" onClick={() => mudar({ dias_semana: x.dias })} style={{
            background: "none", border: "none", padding: "4px 6px", fontSize: 12.5, cursor: "pointer", textDecoration: "underline",
            color: igual(x.dias, a.dias_semana) ? COLORS.verde : COLORS.cinza, fontWeight: igual(x.dias, a.dias_semana) ? 700 : 500,
          }}>
            {x.rotulo}
          </button>
        ))}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 12, marginTop: 12 }}>
        <Select label="Que horas" value={String(a.hora)} options={HORAS} onChange={(e) => mudar({ hora: Number(e.target.value) })} />
        <Select label="Quais contas" value={String(a.dias_antes)} options={opcoesAntes} onChange={(e) => mudar({ dias_antes: Number(e.target.value) })} />
      </div>
      <Chave ligado={a.incluir_vencidas} aoMudar={(v) => mudar({ incluir_vencidas: v })} titulo="Lembrar também as já vencidas e não pagas" />

      <div style={{ background: COLORS.verdePale, color: COLORS.verde, borderRadius: 8, padding: "9px 12px", fontSize: 13, lineHeight: 1.45 }}>
        {descrever(a)}{a.dias_semana.length > 0 && a.dias_semana.length < 7 ? " O que vence num dia sem este aviso vem no aviso anterior." : ""}
      </div>

      <div style={{ fontSize: 13, fontWeight: 600, color: COLORS.cinzaEscuro, marginTop: 14 }}>Como receber</div>
      <CamposComoReceber valor={a} mudar={mudar} geral={geral} />

      {erro && <div role="alert" style={{ marginTop: 12, fontSize: 13, fontWeight: 600, color: COLORS.vermelho }}>{erro}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "flex-end", marginTop: 16 }}>
        <Btn variant="secondary" onClick={aoCancelar} disabled={ocupado}>Voltar</Btn>
        <Btn icon="check" onClick={gravar} disabled={ocupado}>{ocupado ? "Aguarde…" : a.id ? "Gravar alteração" : "Cadastrar aviso"}</Btn>
      </div>
    </div>
  );
}

// ─── Janela do sininho ──────────────────────────────────────────────────────

function Painel({ config, setConfig, aoFechar }) {
  const [editando, setEditando] = useState(null);
  const [novo, setNovo] = useState({ novo_ativo: config.novo_ativo, topico: config.topico ?? "", prioridade: config.prioridade ?? 4 });
  const [ocupado, setOcupado] = useState(false);
  const [aviso, setAviso] = useState(null);
  const geral = config.topico_geral;
  const regras = config.regras ?? [];
  const novoMudou = novo.novo_ativo !== config.novo_ativo || (novo.topico ?? "").trim() !== (config.topico ?? "")
    || Number(novo.prioridade) !== Number(config.prioridade);

  const rodar = async (fn, mensagem) => {
    setOcupado(true);
    setAviso(null);
    const { data, error } = await fn();
    setOcupado(false);
    if (error) { setAviso({ tom: "erro", texto: textoErro(error) }); return null; }
    setAviso({ tom: "ok", texto: typeof mensagem === "function" ? mensagem(data) : mensagem });
    return data;
  };

  const gravarNovo = async () => {
    const data = await rodar(() => supabase.rpc("avisos_pagamentos_salvar", {
      p: { novo_ativo: novo.novo_ativo, topico: (novo.topico ?? "").trim(), prioridade: Number(novo.prioridade) },
    }), "Aviso de pagamento novo gravado.");
    if (data) setConfig(data);
  };

  const alternar = async (r) => {
    const data = await rodar(() => supabase.rpc("avisos_pagamentos_regra_salvar", { p: { ...r, ativo: !r.ativo } }),
      r.ativo ? "Aviso desligado." : "Aviso ligado.");
    if (data) setConfig(data);
  };

  const apagar = async (r) => {
    if (!window.confirm(`Apagar o aviso "${r.nome || descrever(r)}"?`)) return;
    const data = await rodar(() => supabase.rpc("avisos_pagamentos_regra_apagar", { p_id: r.id }), "Aviso apagado.");
    if (data) setConfig(data);
  };

  const testar = (r) => rodar(() => supabase.rpc("avisos_pagamentos_regra_testar", { p_id: r.id }),
    (data) => (String(data).startsWith("avisado") ? "Resumo enviado agora — confira o celular." : "Nada a vencer neste aviso agora; mandei um teste — confira o celular."));

  return (
    <Modal title="Avisos de pagamento no celular" onClose={aoFechar}>
      <div style={{ maxWidth: 580 }}>
        {editando ? (
          <EditarAviso key={editando.id ?? "novo"} inicial={editando} geral={geral} aoCancelar={() => setEditando(null)}
            aoGravar={(data, msg) => { setConfig(data); setEditando(null); setAviso({ tom: "ok", texto: msg }); }} />
        ) : (
          <>
            <p style={{ margin: 0, fontSize: 13, color: COLORS.cinza, lineHeight: 1.5 }}>
              Os avisos chegam no app gratuito <strong>ntfy</strong>. O que você escolher aqui vale para todo mundo
              inscrito no tópico, não só para este aparelho.
            </p>
            {!config.ntfy_ligado && (
              <Amarelo>
                Os avisos no celular ainda não estão ligados. O sócio master liga em <strong>Sincronização → Avisos no celular</strong>
                {" "}(grava o tópico do ntfy). Até lá nada é enviado.
              </Amarelo>
            )}
            {config.pg_cron === false && (
              <Amarelo>
                O agendamento (pg_cron) está desligado no Supabase: os resumos não saem. Ligue em Database → Extensions → pg_cron
                e depois toque em “Religar agendamentos” em Sincronização → Avisos no celular.
              </Amarelo>
            )}

            <Titulo>Contas a vencer</Titulo>
            {regras.length === 0 && (
              <div style={{ fontSize: 13, color: COLORS.cinza, padding: "6px 0 10px" }}>Nenhum aviso cadastrado. Toque em “Novo aviso”.</div>
            )}
            <div style={{ display: "grid", gap: 10 }}>
              {regras.map((r) => (
                <div key={r.id} style={{
                  border: `1.5px solid ${r.ativo ? COLORS.verde : COLORS.cinzaClaro}`, borderRadius: 10, padding: "11px 13px",
                  background: r.ativo ? COLORS.branco : COLORS.cinzaClaro + "55",
                }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <Icon name="sino" size={16} color={r.ativo ? COLORS.verde : COLORS.cinza} />
                    <strong style={{ fontSize: 14, color: COLORS.cinzaEscuro }}>{r.nome || "Aviso sem nome"}</strong>
                    <span style={{
                      fontSize: 11.5, fontWeight: 700, padding: "2px 9px", borderRadius: 20,
                      background: r.ativo ? COLORS.verdePale : COLORS.cinzaClaro, color: r.ativo ? COLORS.verde : COLORS.cinza,
                    }}>
                      {r.ativo ? "Ligado" : "Desligado"}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, color: COLORS.cinzaEscuro, marginTop: 5, lineHeight: 1.45 }}>{descrever(r)}</div>
                  <div style={{ fontSize: 12, color: COLORS.cinza, marginTop: 3 }}><ComoChega topico={r.topico} prioridade={r.prioridade} geral={geral} /></div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 9 }}>
                    <BotaoPequeno disabled={ocupado} onClick={() => setEditando({ ...r, topico: r.topico ?? "", nome: r.nome ?? "", dias_semana: r.dias_semana ?? [] })}>Alterar</BotaoPequeno>
                    <BotaoPequeno disabled={ocupado} onClick={() => testar(r)}>Enviar teste</BotaoPequeno>
                    <BotaoPequeno disabled={ocupado} onClick={() => alternar(r)}>{r.ativo ? "Desligar" : "Ligar"}</BotaoPequeno>
                    <BotaoPequeno disabled={ocupado} cor={COLORS.vermelho} onClick={() => apagar(r)}>Apagar</BotaoPequeno>
                  </div>
                </div>
              ))}
            </div>
            <div style={{ marginTop: 10 }}>
              <Btn variant="ghost" icon="plus" disabled={ocupado} onClick={() => { setAviso(null); setEditando({ ...AVISO_NOVO }); }}>Novo aviso</Btn>
            </div>

            <Titulo>Pagamento novo</Titulo>
            <Chave ligado={novo.novo_ativo} aoMudar={(v) => setNovo((x) => ({ ...x, novo_ativo: v }))}
              titulo="Avisar quando entrar um pagamento novo"
              texto="Na hora em que alguém lança uma conta na programação. Vários de uma vez viram um aviso só." />
            {novo.novo_ativo && <CamposComoReceber valor={novo} mudar={(c) => setNovo((x) => ({ ...x, ...c }))} geral={geral} />}
            {novoMudou && (
              <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 10 }}>
                <Btn icon="check" onClick={gravarNovo} disabled={ocupado}>Gravar pagamento novo</Btn>
              </div>
            )}

            {aviso && (
              <div role="status" style={{ marginTop: 14, fontSize: 13, fontWeight: 600, color: aviso.tom === "ok" ? COLORS.verde : COLORS.vermelho }}>{aviso.texto}</div>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}>
              <Btn variant="secondary" onClick={aoFechar}>Fechar</Btn>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

export default function SininhoPagamentos() {
  const [config, setConfig] = useState(null);
  const [erro, setErro] = useState(null);
  const [aberto, setAberto] = useState(false);

  useEffect(() => {
    if (!supabaseConfigurado) return;
    let ativo = true;
    supabase.rpc("avisos_pagamentos_ler").then(({ data, error }) => {
      if (!ativo) return;
      if (error) setErro(error);
      else { setErro(null); setConfig(data); }
    });
    return () => { ativo = false; };
  }, [aberto]);

  if (!supabaseConfigurado) return null;

  const faltaMigracao83 = config && !Array.isArray(config.regras);
  const ligado = config && config.ntfy_ligado
    && (config.novo_ativo || (config.regras ?? []).some((r) => r.ativo && r.dias_semana?.length));
  const dica = !config ? "Avisos de pagamento no celular"
    : ligado ? "Avisos de pagamento ligados — toque para ver, cadastrar ou mudar"
      : "Avisos de pagamento desligados — toque para configurar";

  return (
    <>
      <button type="button" onClick={() => setAberto(true)} title={dica} aria-label={dica} style={{
        position: "relative", display: "inline-flex", alignItems: "center", gap: 7, padding: "9px 14px", borderRadius: 8,
        border: `1.5px solid ${ligado ? COLORS.verde : COLORS.cinzaClaro}`, background: COLORS.branco, cursor: "pointer",
        color: ligado ? COLORS.verde : COLORS.cinzaEscuro, fontWeight: 600, fontSize: 14, marginLeft: "auto",
      }}>
        <Icon name="sino" size={18} color={ligado ? COLORS.verde : COLORS.cinza} />
        Avisos
        <span aria-hidden style={{
          position: "absolute", top: 5, left: 25, width: 8, height: 8, borderRadius: "50%",
          background: !config ? COLORS.cinzaClaro : ligado ? COLORS.verde : COLORS.vermelho, border: `1.5px solid ${COLORS.branco}`,
        }} />
      </button>

      {aberto && (erro || !config || faltaMigracao83) && (
        <Modal title="Avisos de pagamento no celular" onClose={() => setAberto(false)}>
          <div style={{ maxWidth: 480, fontSize: 13.5, lineHeight: 1.5, color: COLORS.cinzaEscuro }}>
            {faltaMigracao83
              ? <>Para cadastrar vários avisos, falta rodar <code>supabase/migracao-83-varios-avisos-pagamentos.sql</code> no SQL Editor do Supabase.</>
              : !erro ? "Carregando…"
                : semMigracao(erro)
                  ? <>Falta rodar <code>supabase/migracao-82-sininho-avisos-pagamentos.sql</code> e <code>migracao-83-varios-avisos-pagamentos.sql</code> no SQL Editor do Supabase.</>
                  : /fetch|network/i.test(textoErro(erro))
                    ? "Sem internet agora. Os avisos são configurados no servidor — tente de novo quando a conexão voltar."
                    : textoErro(erro)}
          </div>
        </Modal>
      )}
      {aberto && !erro && config && !faltaMigracao83 && (
        <Painel config={config} setConfig={setConfig} aoFechar={() => setAberto(false)} />
      )}
    </>
  );
}
