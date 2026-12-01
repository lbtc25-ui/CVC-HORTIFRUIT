import { useCallback, useEffect, useMemo, useState } from "react";

import { Btn, Card, FiltroPills, Input, Select, TabelaRolavel } from "../components/ui";
import { Aviso, Chave, Chip, MensagensPermissao, ModelosMeta, RegrasWhatsapp, Titulo } from "../components/RegrasWhatsapp";
import {
  CONSENTIMENTO, EVENTO_CONFIG_AGENTE, STATUS_MENSAGEM, TIPOS_MENSAGEM, avisarConfigAgente, conferirStatus,
  configurarWebhookOmni, convidarLoja, definirAvisosDaLoja, enviarTeste, lembretesDeHoje, lerConfig, listarLojasAvisos, listarMensagens,
  listarRegras, salvarConfig,
} from "../lib/agenteWhatsapp";
import { telefoneBonito } from "../lib/agenteWhatsappTexto";
import { supabaseConfigurado } from "../lib/supabase";
import { COLORS } from "../lib/tema";

/**
 * Agente WhatsApp — mensagens automáticas para os clientes, por REGRAS que
 * se montam aqui (quando, para quem, em que condições, com que texto). Quem
 * manda é o banco (migracao-76) e o cron do lembrete (api/agente-whatsapp.js);
 * esta aba liga, conecta, monta as regras e mostra o histórico.
 */

const VERDE_WHATS = "#25D366";

const hora = (iso) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
// ─── Configuração ───────────────────────────────────────────────────────────

function Configuracao({ config, aoSalvar }) {
  const [form, setForm] = useState(() => ({ ...config, token: "", clientToken: "" }));
  const [salvando, setSalvando] = useState(false);
  const [testeNumero, setTesteNumero] = useState(config.numeroTeste ?? "");
  const [retorno, setRetorno] = useState(null);
  const pode = config.podeEditar;
  const zapi = form.provedor === "zapi";
  const omni = form.provedor === "omni";
  const [webhook, setWebhook] = useState(null);

  async function criarWebhook() {
    setWebhook({ carregando: true });
    try {
      const r = await configurarWebhookOmni();
      setWebhook({ ok: true, texto: r.criado ? `Webhook cadastrado no Omni: ${r.url}` : `O webhook já estava cadastrado: ${r.url}` });
    } catch (e) {
      setWebhook({ ok: false, texto: e.message });
    }
  }
  const muda = (campo) => (e) => setForm((f) => ({ ...f, [campo]: e?.target ? e.target.value : e }));

  async function salvar(extra = {}) {
    setSalvando(true);
    setRetorno(null);
    try {
      // As mensagens têm o próprio botão de salvar (cartão Mensagens).
      const conexao = { ...form };
      delete conexao.mensagens;
      delete conexao.padroes;
      const novo = await salvarConfig({ ...conexao, ...extra, intervaloSegundos: Number(form.intervaloSegundos) || 8 });
      setForm((f) => ({ ...f, ...novo, token: "", clientToken: "" }));
      aoSalvar(novo);
      avisarConfigAgente(novo);
      setRetorno({ ok: true, texto: "Configuração salva." });
    } catch (erro) {
      setRetorno({ ok: false, texto: erro.message });
    } finally {
      setSalvando(false);
    }
  }

  async function testar() {
    setRetorno(null);
    try {
      const id = await enviarTeste(testeNumero);
      setRetorno(id
        ? { ok: true, texto: "Teste enviado. O resultado aparece no histórico em instantes." }
        : { ok: false, texto: "Não foi possível registrar o teste." });
    } catch (erro) {
      setRetorno({ ok: false, texto: erro.message });
    }
  }

  return (
    <Card>
      <Titulo sub={omni
        ? "API oficial da Meta, pelo Z-API Omni: o número da distribuidora conectado na Meta Cloud API (de preferência em Coexistência, mantendo o app no celular)."
        : "WhatsApp não oficial, conectado ao número da distribuidora pelo QR code."}>Conexão</Titulo>
      <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Chave ligado={Boolean(form.ativo)} disabled={!pode || salvando} rotulo="Agente ligado"
            aoMudar={(v) => { setForm((f) => ({ ...f, ativo: v })); salvar({ ativo: v }); }} />
          <div>
            <strong style={{ fontSize: 14, color: COLORS.cinzaEscuro }}>{form.ativo ? "Agente ligado" : "Agente desligado"}</strong>
            <div style={{ fontSize: 12.5, color: COLORS.cinza }}>{form.ativo ? "Mandando o que as regras de envio, abaixo, mandarem." : "Nenhuma mensagem sai enquanto estiver desligado."}</div>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 12 }}>
          <Select label="Provedor" value={form.provedor} onChange={muda("provedor")} disabled={!pode}
            options={[
              { value: "omni", label: "Meta oficial (Z-API Omni)" },
              { value: "zapi", label: "Z-API (QR code, não oficial)" },
              { value: "evolution", label: "Evolution API (QR code, não oficial)" },
            ]} />
          {form.provedor === "evolution" && <Input label="Endereço do servidor Evolution" placeholder="https://evolution.suaempresa.com" value={form.urlBase ?? ""} onChange={muda("urlBase")} disabled={!pode} />}
          <Input label={omni ? "ID do canal (Omni → Conexões → Detalhes)" : zapi ? "ID da instância" : "Nome da instância"} value={form.instancia ?? ""} onChange={muda("instancia")} disabled={!pode} />
          <Input label={omni ? "Secret Key (Omni → Segurança)" : zapi ? "Token da instância" : "API key"} type="password" autoComplete="off"
            placeholder={config.temToken ? "•••••• (salvo — deixe vazio para manter)" : ""} value={form.token} onChange={muda("token")} disabled={!pode} />
          {zapi && <Input label="Client-Token (segurança da conta)" type="password" autoComplete="off"
            placeholder={config.temClientToken ? "•••••• (salvo — deixe vazio para manter)" : "opcional"} value={form.clientToken} onChange={muda("clientToken")} disabled={!pode} />}
          <Input label="Endereço do app (para o link de pedido)" placeholder="https://seu-app.vercel.app" value={form.urlApp ?? ""} onChange={muda("urlApp")} disabled={!pode} />
          {!omni && <Input label="Intervalo entre mensagens (segundos)" type="number" min={1} max={15} value={form.intervaloSegundos ?? 8} onChange={muda("intervaloSegundos")} disabled={!pode} />}
          <Input label="Modo teste: mandar tudo para" placeholder="vazio = mandar para os clientes" value={form.numeroTeste ?? ""} onChange={muda("numeroTeste")} disabled={!pode} />
        </div>

        {omni ? (
          <div style={{ fontSize: 12.5, color: COLORS.cinzaEscuro, background: COLORS.creme, borderRadius: 10, padding: "10px 12px", lineHeight: 1.5, display: "flex", flexDirection: "column", gap: 8 }}>
            <div>
              <strong>Respostas dos clientes (SIM / NÃO / SAIR):</strong> o app cadastra sozinho o webhook no canal do Omni
              (depois de salvar o ID do canal e a Secret Key). Precisa da <em>WHATSAPP_WEBHOOK_TOKEN</em> cadastrada na Vercel.
              Sem isso o convite sai, mas o SIM não chega e nenhuma atualização é enviada.
            </div>
            {pode && (
              <div><Btn variant="ghost" onClick={criarWebhook} disabled={webhook?.carregando}>{webhook?.carregando ? "Cadastrando…" : "Cadastrar webhook no Omni"}</Btn></div>
            )}
            {webhook && !webhook.carregando && <Aviso cor={webhook.ok ? COLORS.verde : COLORS.vermelho} fundo={webhook.ok ? COLORS.verdePale : "#FFEBEE"}>{webhook.texto}</Aviso>}
          </div>
        ) : (
        <div style={{ fontSize: 12.5, color: COLORS.cinzaEscuro, background: COLORS.creme, borderRadius: 10, padding: "10px 12px", lineHeight: 1.5 }}>
          <strong>Respostas dos clientes (SIM / NÃO / SAIR):</strong> cadastre no provedor o webhook
          {zapi ? " “Ao receber”" : " da instância (evento MESSAGES_UPSERT)"}:
          <div style={{ fontFamily: "monospace", fontSize: 12, overflowWrap: "anywhere", marginTop: 4 }}>
            {`${window.location.origin}/api/whatsapp-webhook?token=`}<em>WHATSAPP_WEBHOOK_TOKEN</em>
          </div>
          (a mesma senha cadastrada na Vercel). Sem isso o convite sai, mas o SIM não chega e nenhuma atualização é enviada.
        </div>
        )}

        {pode ? (
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
            <Btn icon="check" onClick={() => salvar()} disabled={salvando}>{salvando ? "Salvando…" : "Salvar"}</Btn>
            <div style={{ flex: "1 1 180px", maxWidth: 240 }}>
              <Input label="Número para teste" placeholder="(79) 9…" value={testeNumero} onChange={(e) => setTesteNumero(e.target.value)} />
            </div>
            <Btn variant="ghost" onClick={testar} disabled={!testeNumero.trim()}>Enviar teste</Btn>
            {omni && (
              <div style={{ fontSize: 12, color: COLORS.cinza, flexBasis: "100%" }}>
                Na API oficial o teste vai como texto livre: só chega se esse número mandou mensagem para o WhatsApp da
                distribuidora nas últimas 24 horas. Mande um “oi” antes de testar.
              </div>
            )}
          </div>
        ) : (
          <div style={{ fontSize: 12.5, color: COLORS.cinza }}>Só o sócio master altera a configuração.</div>
        )}
        {retorno && <Aviso cor={retorno.ok ? COLORS.verde : COLORS.vermelho} fundo={retorno.ok ? COLORS.verdePale : "#FFEBEE"}>{retorno.texto}</Aviso>}
      </div>
    </Card>
  );
}

// ─── Lembretes de hoje ──────────────────────────────────────────────────────

function Lembretes({ podeMandar, aoMandar }) {
  const [estado, setEstado] = useState({ carregando: false, dados: null, erro: "" });

  async function carregar(simular) {
    if (!simular && !window.confirm("Mandar agora os lembretes de pedido para essas lojas?")) return;
    setEstado((e) => ({ ...e, carregando: true, erro: "" }));
    try {
      const dados = await lembretesDeHoje({ simular });
      setEstado({ carregando: false, dados, erro: "" });
      if (!simular) aoMandar();
    } catch (erro) {
      setEstado({ carregando: false, dados: null, erro: erro.message });
    }
  }

  const { dados } = estado;
  return (
    <Card>
      <Titulo sub="Sai sozinho todo dia às 15h. A Previsão de Pedidos diz quem está na véspera ou passou do dia (quem foi sinalizado lá não entra); as regras de lembrete decidem se manda, para quem e o texto.">
        Lembretes de pedido
      </Titulo>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
        <Btn variant="secondary" onClick={() => carregar(true)} disabled={estado.carregando}>
          {estado.carregando ? "Calculando…" : "Ver quem recebe hoje"}
        </Btn>
        {podeMandar && dados?.simulado && dados.lembretes?.length > 0 && (
          <Btn onClick={() => carregar(false)} disabled={estado.carregando}>Mandar agora</Btn>
        )}
      </div>
      {estado.erro && <div style={{ marginTop: 12 }}><Aviso cor={COLORS.vermelho} fundo="#FFEBEE">{estado.erro}</Aviso></div>}
      {dados && !dados.simulado && (
        <div style={{ marginTop: 12 }}>
          <Aviso cor={COLORS.verde} fundo={COLORS.verdePale}>
            {dados.enviados} mensagem(ns) de lembrete na fila ({dados.candidatos} loja(s) na véspera ou atrasadas
            {dados.barrados ? `, ${dados.barrados} fora das regras` : ""}). O que já tinha saído hoje não repete.
          </Aviso>
        </div>
      )}
      {dados?.simulado && (
        <div style={{ marginTop: 12, display: "flex", flexDirection: "column", gap: 8 }}>
          {!dados.ativo && <Aviso>O agente está desligado: nada disso sai até ligar.</Aviso>}
          <div style={{ fontSize: 12.5, color: COLORS.cinza }}>
            {dados.candidatos} loja(s) na véspera ou atrasadas hoje · {dados.lembretes.length} mensagem(ns) pelas regras
            {dados.barrados ? ` · ${dados.barrados} loja(s) sem regra que se encaixe` : ""}
          </div>
          {dados.lembretes.length === 0 && <div style={{ fontSize: 13, color: COLORS.cinza }}>Ninguém para lembrar hoje.</div>}
          {dados.lembretes.map((l, i) => (
            <details key={`${l.tipo}-${l.lojaId}-${i}`} style={{ border: `1px solid ${COLORS.cinzaClaro}`, borderRadius: 10, padding: "10px 12px" }}>
              <summary style={{ cursor: "pointer", fontSize: 13.5, color: COLORS.cinzaEscuro }}>
                <strong>{l.loja}</strong>{" "}
                <Chip cor={l.tipo === "vespera" ? COLORS.azul : COLORS.laranjaEscuro} fundo={l.tipo === "vespera" ? "#E3F0F7" : "#FFF4EC"}>
                  {l.tipo === "vespera" ? "Véspera" : "Não pediu"}
                </Chip>{" "}
                <span style={{ fontSize: 12, color: COLORS.cinza }}>{l.nome} · {l.para}: {telefoneBonito(l.destino)}</span>
                {l.sem_modelo && <>{" "}<Chip cor={COLORS.vermelho} fundo="#FFEBEE">sem modelo aprovado: não sai</Chip></>}
              </summary>
              <div style={{ whiteSpace: "pre-wrap", fontSize: 13, color: COLORS.cinzaEscuro, marginTop: 8 }}>{l.texto}</div>
            </details>
          ))}
        </div>
      )}
    </Card>
  );
}

// ─── Histórico ──────────────────────────────────────────────────────────────

function Historico({ mensagens, lojas, regras }) {
  const [filtro, setFiltro] = useState("todas");
  const [aberta, setAberta] = useState(null);
  const nomeLoja = useMemo(() => new Map(lojas.map((l) => [l.id, l.nome])), [lojas]);
  const nomeRegra = useMemo(() => new Map(regras.map((r) => [r.id, r.nome])), [regras]);
  const lista = filtro === "todas" ? mensagens : mensagens.filter((m) => m.status === filtro || m.tipo === filtro);

  return (
    <Card>
      <Titulo sub="As últimas 300 mensagens. Toque numa linha para ver o texto.">Histórico</Titulo>
      <div style={{ marginBottom: 12 }}>
        <FiltroPills selecionado={filtro} aoSelecionar={setFiltro} opcoes={[
          { valor: "todas", rotulo: "Todas" },
          { valor: "erro", rotulo: "Com erro" },
          { valor: "ignorado", rotulo: "Não enviadas" },
          ...Object.entries(TIPOS_MENSAGEM).map(([valor, rotulo]) => ({ valor, rotulo })),
        ]} />
      </div>
      {lista.length === 0 ? (
        <div style={{ fontSize: 13, color: COLORS.cinza }}>Nenhuma mensagem.</div>
      ) : (
        <TabelaRolavel>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ textAlign: "left", color: COLORS.cinza, fontSize: 12 }}>
                <th style={{ padding: "6px 8px" }}>Quando</th>
                <th style={{ padding: "6px 8px" }}>Tipo</th>
                <th style={{ padding: "6px 8px" }}>Loja</th>
                <th style={{ padding: "6px 8px" }}>Para</th>
                <th style={{ padding: "6px 8px" }}>Situação</th>
              </tr>
            </thead>
            <tbody>
              {lista.map((m) => {
                const s = STATUS_MENSAGEM[m.status] ?? STATUS_MENSAGEM.enviando;
                return [
                  <tr key={m.id} onClick={() => setAberta(aberta === m.id ? null : m.id)}
                    style={{ borderTop: `1px solid ${COLORS.cinzaClaro}`, cursor: "pointer" }}>
                    <td style={{ padding: "8px", whiteSpace: "nowrap" }}>{hora(m.criado_em)}</td>
                    <td style={{ padding: "8px" }}>
                      {TIPOS_MENSAGEM[m.tipo] ?? m.tipo}
                      {m.regra_id && nomeRegra.get(m.regra_id) && nomeRegra.get(m.regra_id) !== TIPOS_MENSAGEM[m.tipo] && (
                        <div style={{ fontSize: 11.5, color: COLORS.cinza }}>regra: {nomeRegra.get(m.regra_id)}</div>
                      )}
                    </td>
                    <td style={{ padding: "8px" }}>{nomeLoja.get(m.loja_id) ?? "—"}</td>
                    <td style={{ padding: "8px", whiteSpace: "nowrap" }}>{telefoneBonito(m.destino)}</td>
                    <td style={{ padding: "8px" }}>
                      <Chip cor={s.cor} fundo={s.fundo}>{s.rotulo}</Chip>
                      {m.detalhe && <div style={{ fontSize: 11.5, color: COLORS.cinza, marginTop: 3 }}>{m.detalhe}</div>}
                    </td>
                  </tr>,
                  aberta === m.id && (
                    <tr key={`${m.id}-texto`}>
                      <td colSpan={5} style={{ padding: "4px 8px 12px", whiteSpace: "pre-wrap", color: COLORS.cinzaEscuro, background: COLORS.creme }}>
                        {m.texto}
                      </td>
                    </tr>
                  ),
                ];
              })}
            </tbody>
          </table>
        </TabelaRolavel>
      )}
    </Card>
  );
}

// ─── Lojas ──────────────────────────────────────────────────────────────────

function BotaoConvite({ consentimento, aoConvidar }) {
  const [enviando, setEnviando] = useState(false);
  async function convidar() {
    const texto = consentimento === "recusado"
      ? "Este cliente respondeu que NÃO quer receber. Mandar o convite de novo mesmo assim?"
      : "Mandar agora o convite (“Deseja receber atualizações…?”) para esta loja?";
    if (!window.confirm(texto)) return;
    setEnviando(true);
    try { await aoConvidar(); } finally { setEnviando(false); }
  }
  return (
    <button type="button" onClick={convidar} disabled={enviando}
      style={{
        background: COLORS.branco, border: `1px solid ${COLORS.verde}66`, color: COLORS.verde, borderRadius: 8,
        padding: "6px 10px", fontSize: 12.5, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap", opacity: enviando ? 0.6 : 1,
      }}>
      {enviando ? "Enviando…" : consentimento === "nenhum" ? "Convidar" : "Convidar de novo"}
    </button>
  );
}

function Lojas({ lojas, aoMudar, aoConvidar }) {
  const [busca, setBusca] = useState("");
  const [so, setSo] = useState("todas");
  const termo = busca.trim().toLowerCase();
  const lista = lojas
    .filter((l) => l.ativa)
    .filter((l) => !termo || l.nome.toLowerCase().includes(termo))
    .filter((l) => so === "todas" || (so === "sem" ? !l.telefone : so === "fora" ? !l.recebe : l.consentimento === so));
  const conta = (c) => lojas.filter((l) => l.ativa && l.consentimento === c).length;
  const semTelefone = lojas.filter((l) => l.ativa && !l.telefone).length;

  return (
    <Card>
      <Titulo sub="O telefone é o da loja (ou, sem ele, o da rede) — muda-se no cadastro, em Clientes. A chave desliga a loja; o convite é a permissão do próprio cliente, por número.">
        Lojas que recebem
      </Titulo>
      {semTelefone > 0 && <div style={{ marginBottom: 12 }}><Aviso>{semTelefone} loja(s) ativa(s) sem telefone: não recebem nada até cadastrar.</Aviso></div>}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
        <div style={{ flex: "1 1 220px" }}><Input placeholder="Buscar loja…" value={busca} onChange={(e) => setBusca(e.target.value)} /></div>
        <FiltroPills selecionado={so} aoSelecionar={setSo} opcoes={[
          { valor: "todas", rotulo: "Todas" },
          { valor: "aceito", rotulo: `Aceitaram (${conta("aceito")})` },
          { valor: "perguntado", rotulo: `Sem resposta (${conta("perguntado")})` },
          { valor: "recusado", rotulo: `Não querem (${conta("recusado")})` },
          { valor: "nenhum", rotulo: `Não convidadas (${conta("nenhum")})` },
          { valor: "sem", rotulo: "Sem telefone" }, { valor: "fora", rotulo: "Desligadas" },
        ]} />
      </div>
      <div style={{ display: "flex", flexDirection: "column" }}>
        {lista.map((l) => (
          <div key={l.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "9px 2px", borderTop: `1px solid ${COLORS.cinzaClaro}` }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 600, color: COLORS.cinzaEscuro }}>{l.nome}</div>
              <div style={{ fontSize: 12, color: l.telefone ? COLORS.cinza : COLORS.vermelho }}>
                {l.telefone ? `${telefoneBonito(l.telefone)}${l.doRede ? " (da rede)" : ""}` : "Sem telefone"}
              </div>
              {l.telefone && (
                <div style={{ marginTop: 4 }}>
                  <Chip cor={CONSENTIMENTO[l.consentimento].cor} fundo={CONSENTIMENTO[l.consentimento].fundo}>
                    {CONSENTIMENTO[l.consentimento].rotulo}
                  </Chip>
                </div>
              )}
            </div>
            {l.telefone && l.recebe && l.consentimento !== "aceito" && (
              <BotaoConvite consentimento={l.consentimento} aoConvidar={() => aoConvidar(l.id)} />
            )}
            <Chave ligado={l.recebe} rotulo={`Avisos para ${l.nome}`} aoMudar={(v) => aoMudar(l.id, v)} />
          </div>
        ))}
        {lista.length === 0 && <div style={{ fontSize: 13, color: COLORS.cinza }}>Nenhuma loja.</div>}
      </div>
    </Card>
  );
}

// ─── Página ─────────────────────────────────────────────────────────────────

export default function AgenteWhatsapp({ dados = {} }) {
  const [config, setConfig] = useState(null);
  const [mensagens, setMensagens] = useState([]);
  const [lojas, setLojas] = useState([]);
  const [regras, setRegras] = useState([]);
  const [erro, setErro] = useState("");
  const [atualizando, setAtualizando] = useState(false);

  const carregar = useCallback(async () => {
    setAtualizando(true);
    try {
      await conferirStatus().catch(() => {});
      const [cfg, msgs, ljs, rgs] = await Promise.all([lerConfig(), listarMensagens(), listarLojasAvisos(), listarRegras()]);
      setConfig(cfg);
      setMensagens(msgs);
      setLojas(ljs);
      setRegras(rgs);
      setErro("");
    } catch (e) {
      setErro(e.message);
    } finally {
      setAtualizando(false);
    }
  }, []);

  // Ligou/desligou pelo botão do cabeçalho: a aba acompanha.
  useEffect(() => {
    const ouvir = (e) => setConfig(e.detail);
    window.addEventListener(EVENTO_CONFIG_AGENTE, ouvir);
    return () => window.removeEventListener(EVENTO_CONFIG_AGENTE, ouvir);
  }, []);

  useEffect(() => {
    if (!supabaseConfigurado) return undefined;
    const inicio = setTimeout(carregar, 0);
    const relogio = setInterval(carregar, 60_000);
    return () => { clearTimeout(inicio); clearInterval(relogio); };
  }, [carregar]);

  async function mudarLoja(id, recebe) {
    setLojas((ls) => ls.map((l) => (l.id === id ? { ...l, recebe } : l)));
    try {
      await definirAvisosDaLoja(id, recebe);
    } catch (e) {
      setLojas((ls) => ls.map((l) => (l.id === id ? { ...l, recebe: !recebe } : l)));
      setErro(e.message);
    }
  }

  async function convidar(id) {
    try {
      await convidarLoja(id);
      await carregar();
    } catch (e) {
      setErro(e.message);
    }
  }

  const hoje = new Date().toDateString();
  const deHoje = mensagens.filter((m) => new Date(m.criado_em).toDateString() === hoje);
  const conta = (status) => deHoje.filter((m) => m.status === status).length;

  if (!supabaseConfigurado) {
    return <Card><Aviso>O agente de WhatsApp precisa do Supabase configurado — não funciona no modo demonstração.</Aviso></Card>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ width: 40, height: 40, borderRadius: 12, background: VERDE_WHATS, display: "flex", alignItems: "center", justifyContent: "center", color: COLORS.branco, fontWeight: 800 }}>W</div>
        <div style={{ flex: 1, minWidth: 200 }}>
          <h2 style={{ margin: 0, fontSize: 20, color: COLORS.cinzaEscuro }}>Agente WhatsApp</h2>
          <div style={{ fontSize: 13, color: COLORS.cinza }}>Avisos automáticos de pedido, entrega e promotor, e lembrete de pedido.</div>
        </div>
        {config && (
          <Chip cor={config.ativo ? COLORS.verde : COLORS.cinzaEscuro} fundo={config.ativo ? COLORS.verdePale : COLORS.cinzaClaro}>
            {config.ativo ? "Ligado" : "Desligado"}
          </Chip>
        )}
        <Btn variant="secondary" icon="sync" onClick={carregar} disabled={atualizando}>{atualizando ? "Atualizando…" : "Atualizar"}</Btn>
      </div>

      {erro && <Aviso cor={COLORS.vermelho} fundo="#FFEBEE">{erro}</Aviso>}
      {config?.ativo && config.numeroTeste && (
        <Aviso>Modo teste: todas as mensagens estão indo para {telefoneBonito(config.numeroTeste)}, não para os clientes.</Aviso>
      )}

      {config && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
          {[["Enviadas hoje", conta("enviado"), COLORS.verde], ["Na fila", conta("enviando"), "#856404"],
            ["Com erro", conta("erro"), COLORS.vermelho], ["Não enviadas", conta("ignorado"), COLORS.cinza]].map(([r, n, cor]) => (
            <Card key={r} style={{ padding: 16 }}>
              <div style={{ fontSize: 12.5, color: COLORS.cinza }}>{r}</div>
              <div style={{ fontSize: 26, fontWeight: 700, color: cor }}>{n}</div>
            </Card>
          ))}
        </div>
      )}

      {config && <Configuracao key={`${config.podeEditar}-${config.ativo}`} config={config} aoSalvar={setConfig} />}
      {config?.provedor === "omni" && <ModelosMeta config={config} regras={regras} pode={config.podeEditar} aoAtualizar={carregar} />}
      {config && <RegrasWhatsapp regras={regras} setRegras={setRegras} dados={dados} pode={config.podeEditar} omni={config.provedor === "omni"} aoErro={setErro} />}
      {config && <MensagensPermissao key={JSON.stringify(config.mensagens)} config={config} aoSalvar={setConfig} />}
      {config && <Lembretes podeMandar={config.podeEditar} aoMandar={carregar} />}
      {config && <Historico mensagens={mensagens} lojas={lojas} regras={regras} />}
      {config && <Lojas lojas={lojas} aoMudar={mudarLoja} aoConvidar={convidar} />}
    </div>
  );
}
