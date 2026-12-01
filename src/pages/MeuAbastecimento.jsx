import { useEffect, useRef, useState } from "react";

import LinkComprovante from "../components/LinkComprovante";
import { Btn, Card, Icon, Input, Select } from "../components/ui";
import { useAuth } from "../contexts/auth-context";
import { meusAbastecimentos, opcoesAbastecimento, registrarAbastecimento } from "../lib/abastecimentoMotorista";
import { formatarData, hojeISO } from "../lib/datas";
import { brl, COLORS } from "../lib/tema";

const TIPOS_COMBUSTIVEL = ["Diesel", "Gasolina", "Etanol"];

// Situação de cada lançamento: chega «pendente» e o escritório confirma ou
// recusa (migração 72). Sem a migração, vem vazio e não mostra nada.
const SITUACAO = {
  pendente: { rotulo: "Aguardando confirmação", bg: "#FFF3CD", cor: "#856404" },
  confirmado: { rotulo: "Confirmado", bg: COLORS.verdePale, cor: COLORS.verde },
  recusado: { rotulo: "Recusado", bg: "#FFEBEE", cor: "#B02A37" },
};

const formVazio = (motorista = "") => ({
  data: hojeISO(), veiculoId: "", motorista, tipoCombustivel: TIPOS_COMBUSTIVEL[0], kmAtual: "", litros: "", valor: "",
});

/**
 * A tela de abastecimento do motorista: escolhe o veículo e quem dirigia,
 * informa km do painel, litros e valor pago, e tira a foto do cupom do posto.
 * O lançamento chega à aba Combustível do escritório como «pendente»: só
 * conta depois que um sócio master ou assistente administrativo confere a
 * foto e confirma (ou recusa, com motivo). Aqui ele vê o que ele mesmo
 * lançou nos últimos 30 dias e a situação de cada um.
 */
export default function MeuAbastecimento() {
  const { usuario } = useAuth();
  const usuarioId = usuario?.id;
  const [opcoes, setOpcoes] = useState({ veiculos: [], motoristas: [], eu: "" });
  const [lancados, setLancados] = useState([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState(null);
  const [mensagem, setMensagem] = useState(null);
  const [form, setForm] = useState(formVazio());
  const [foto, setFoto] = useState(null);
  const [previa, setPrevia] = useState(null);
  const [salvando, setSalvando] = useState(false);
  const inputFoto = useRef(null);

  useEffect(() => {
    let vivo = true;
    Promise.all([opcoesAbastecimento(), meusAbastecimentos()])
      .then(([o, lista]) => {
        if (!vivo) return;
        setOpcoes(o);
        setLancados(lista);
        setForm((f) => ({ ...f, motorista: f.motorista || o.eu, veiculoId: f.veiculoId || (o.veiculos.length === 1 ? o.veiculos[0].id : "") }));
        setErro(null);
      })
      .catch((e) => vivo && setErro(String(e?.message ?? e)))
      .finally(() => vivo && setCarregando(false));
    return () => { vivo = false; };
  }, []);

  // A prévia da foto é um blob local: libera quando troca ou sai da tela.
  useEffect(() => () => { if (previa) URL.revokeObjectURL(previa); }, [previa]);

  const escolherFoto = (e) => {
    const arquivo = e.target.files?.[0];
    e.target.value = "";
    if (!arquivo) return;
    setFoto(arquivo);
    setPrevia(arquivo.type.startsWith("image/") ? URL.createObjectURL(arquivo) : null);
  };

  const campo = (nome) => (e) => setForm((f) => ({ ...f, [nome]: e.target.value }));

  const veiculo = opcoes.veiculos.find((v) => v.id === form.veiculoId);
  const litros = Number(form.litros) || 0;
  const valor = Number(form.valor) || 0;
  const km = form.kmAtual === "" ? null : Number(form.kmAtual);
  // Km menor ou igual ao último lançado quase sempre é erro de digitação: avisa, mas não trava.
  const kmSuspeito = km != null && veiculo?.ultimoKm != null && km <= veiculo.ultimoKm;

  const faltando = [
    !form.veiculoId && "o veículo",
    !form.motorista && "o motorista",
    km == null && "o km do painel",
    litros <= 0 && "os litros",
    valor <= 0 && "o valor pago",
    !foto && "a foto do cupom",
  ].filter(Boolean);

  const salvar = async () => {
    if (faltando.length || salvando) return;
    if (kmSuspeito && !confirm(`O último km lançado para ${veiculo.nome} foi ${veiculo.ultimoKm.toLocaleString("pt-BR")}. Confirma ${km.toLocaleString("pt-BR")} km?`)) return;
    setSalvando(true);
    setMensagem(null);
    try {
      await registrarAbastecimento(usuarioId, { ...form, foto });
      setMensagem({ tipo: "ok", texto: `Abastecimento de ${veiculo?.nome ?? "veículo"} enviado: ${litros.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} L, ${brl(valor)}. Agora é só aguardar o escritório confirmar.` });
      setForm(formVazio(form.motorista));
      setFoto(null);
      setPrevia(null);
      const [o, lista] = await Promise.all([opcoesAbastecimento(), meusAbastecimentos()]);
      setOpcoes(o);
      setLancados(lista);
    } catch (e) {
      setMensagem({ tipo: "erro", texto: String(e?.message ?? e) });
    } finally {
      setSalvando(false);
    }
  };

  const opcoesMotorista = [
    { value: "", label: "Selecione..." },
    ...opcoes.motoristas.map((m) => ({ value: m, label: m })),
    ...(form.motorista && !opcoes.motoristas.includes(form.motorista) ? [{ value: form.motorista, label: form.motorista }] : []),
  ];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16, maxWidth: 560 }}>
      {erro && <Aviso mensagem={{ tipo: "erro", texto: erro }} />}

      <Card style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div>
          <h3 style={{ margin: 0, fontSize: 16, color: COLORS.cinzaEscuro }}>Registrar abastecimento</h3>
          <p style={{ margin: "3px 0 0", fontSize: 12.5, color: COLORS.cinza }}>
            Preencha na hora, no posto, e tire a foto do cupom. O escritório confere e confirma.
          </p>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <Select label="Veículo *" value={form.veiculoId} onChange={campo("veiculoId")} disabled={carregando}
            options={[{ value: "", label: carregando ? "Carregando…" : "Selecione..." }, ...opcoes.veiculos.map((v) => ({ value: v.id, label: v.placa ? `${v.nome} · ${v.placa}` : v.nome }))]} />
          <Select label="Motorista *" value={form.motorista} onChange={campo("motorista")} disabled={carregando} options={opcoesMotorista} />
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <Input label="Data *" type="date" value={form.data} max={hojeISO()} onChange={campo("data")} />
          <Select label="Combustível *" value={form.tipoCombustivel} onChange={campo("tipoCombustivel")}
            options={TIPOS_COMBUSTIVEL.map((t) => ({ value: t, label: t }))} />
        </div>

        <div>
          <Input label="Km do painel *" type="number" inputMode="numeric" min="0" step="1" value={form.kmAtual} onChange={campo("kmAtual")} />
          {veiculo?.ultimoKm != null && (
            <div style={{ fontSize: 12, color: kmSuspeito ? "#B02A37" : COLORS.cinza, marginTop: 4 }}>
              Último km lançado para {veiculo.nome}: {veiculo.ultimoKm.toLocaleString("pt-BR")} km
              {kmSuspeito ? " — o km de agora deveria ser maior." : ""}
            </div>
          )}
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <Input label="Litros *" type="number" inputMode="decimal" min="0" step="0.01" value={form.litros} onChange={campo("litros")} />
          <Input label="Valor pago (R$) *" type="number" inputMode="decimal" min="0" step="0.01" value={form.valor} onChange={campo("valor")} />
        </div>
        {litros > 0 && valor > 0 && (
          <div style={{ fontSize: 12.5, color: COLORS.cinza, marginTop: -6 }}>
            {brl(valor / litros)} por litro
          </div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: COLORS.cinzaEscuro }}>Foto do cupom *</span>
          <input ref={inputFoto} type="file" accept="image/*,application/pdf" capture="environment" onChange={escolherFoto} style={{ display: "none" }} />
          {previa && (
            <img src={previa} alt="Foto do cupom" style={{ maxWidth: "100%", maxHeight: 260, objectFit: "contain", borderRadius: 8, border: `1px solid ${COLORS.cinzaClaro}` }} />
          )}
          {foto && !previa && <div style={{ fontSize: 13, color: COLORS.cinza }}>{foto.name}</div>}
          <Btn variant={foto ? "secondary" : "ghost"} icon="camera" onClick={() => inputFoto.current?.click()}>
            {foto ? "Tirar outra foto" : "Tirar foto do cupom"}
          </Btn>
        </div>

        {mensagem && <Aviso mensagem={mensagem} />}

        <Btn icon="check" onClick={salvar} disabled={salvando || carregando || faltando.length > 0} style={{ justifyContent: "center" }}>
          {salvando ? "Enviando…" : "Registrar abastecimento"}
        </Btn>
        {faltando.length > 0 && !carregando && (
          <div style={{ fontSize: 12, color: COLORS.cinza, marginTop: -6 }}>Falta: {faltando.join(", ")}.</div>
        )}
      </Card>

      <div style={{ fontSize: 12, fontWeight: 700, color: COLORS.cinza, textTransform: "uppercase", letterSpacing: 0.5, margin: "4px 2px" }}>
        Lançados por você · últimos 30 dias
      </div>
      {lancados.map((a) => {
        const situacao = SITUACAO[a.confirmacao];
        return (
        <Card key={a.id} style={{ padding: "12px 16px", display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", opacity: a.confirmacao === "recusado" ? 0.8 : 1 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 700, color: COLORS.cinzaEscuro, fontSize: 14 }}>
              {formatarData(a.data)} · {a.veiculo || "—"}
            </div>
            <div style={{ fontSize: 12.5, color: COLORS.cinza, marginTop: 2 }}>
              {a.motorista || "—"} · {a.tipoCombustivel} · {a.kmAtual.toLocaleString("pt-BR")} km · {a.litros.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} L
            </div>
            {situacao && (
              <span style={{ display: "inline-block", marginTop: 6, background: situacao.bg, color: situacao.cor, padding: "2px 10px", borderRadius: 20, fontSize: 12, fontWeight: 600 }}>
                {situacao.rotulo}
              </span>
            )}
            {a.confirmacao === "recusado" && (
              <div style={{ fontSize: 12.5, color: "#B02A37", marginTop: 4 }}>
                {a.recusaMotivo ? `Motivo: ${a.recusaMotivo}` : "Fale com o escritório."} Se precisar, lance de novo.
              </div>
            )}
          </div>
          <div style={{ textAlign: "right", flexShrink: 0 }}>
            <div style={{ fontWeight: 700, color: COLORS.laranjaEscuro, fontSize: 14 }}>{brl(a.valor)}</div>
            <LinkComprovante caminho={a.cupomPath} nome="Cupom do posto" />
          </div>
        </Card>
        );
      })}
      {!carregando && !erro && lancados.length === 0 && (
        <Card style={{ textAlign: "center", color: COLORS.cinza, padding: 28, fontSize: 13 }}>
          Nenhum abastecimento lançado por você nos últimos 30 dias.
        </Card>
      )}
    </div>
  );
}

const Aviso = ({ mensagem }) => {
  const erro = mensagem.tipo === "erro";
  return (
    <div style={{
      background: erro ? "#FFEBEE" : COLORS.verdePale,
      color: erro ? "#B02A37" : COLORS.verde,
      borderRadius: 10, padding: "10px 13px", fontSize: 13, display: "flex", gap: 8, alignItems: "flex-start",
    }}>
      <Icon name={erro ? "alert" : "check"} size={15} color={erro ? "#B02A37" : COLORS.verde} />
      <span>{mensagem.texto}</span>
    </div>
  );
};
