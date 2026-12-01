import { useEffect, useRef, useState } from "react";

import { boletoJaLancado, lerCodigoBoleto } from "../lib/boleto";
import { boletoValido, criarDecodificador, FAIXAS_FOTO } from "../lib/codigoDeBarras";
import { COLORS } from "../lib/tema";
import { Btn, Icon, Input, Modal } from "./ui";

/**
 * Regiões da imagem onde procurar as barras, em [x, y, largura, altura]
 * relativos (0 a 1) e se é para girar. As barras do boleto são finas: em vez
 * de reduzir a imagem inteira (e borrar as barras), recorta faixas e lê cada
 * uma no tamanho original.
 */
const FAIXAS_CAMERA = [
  [0, 0.3, 1, 0.4, false], // a faixa do retângulo da tela
  [0.3, 0, 0.4, 1, true], // boleto em pé (celular em pé, barras de cima a baixo)
];

function abrirImagem(arquivo) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Não consegui abrir essa foto."));
    img.src = URL.createObjectURL(arquivo);
  });
}

const estiloArquivo = {
  display: "inline-flex", alignItems: "center", gap: 7, padding: "9px 18px", borderRadius: 8, fontWeight: 600,
  fontSize: 14, cursor: "pointer", background: COLORS.cinzaClaro, color: COLORS.cinzaEscuro, alignSelf: "flex-start",
};

/**
 * Janela de leitura do boleto: câmera ao vivo, foto do código de barras ou
 * linha digitável digitada/colada. Chama `aoLer(lido)` com o que entendeu do
 * código. Com `boletos`, avisa (e para de ler) quando o boleto já foi lançado.
 * Mesmo leitor do sistema da fazenda.
 */
export default function LeitorBoleto({ aoLer, aoFechar, boletos }) {
  const video = useRef(null);
  const [cameraErro, setCameraErro] = useState(null);
  const [cameraLigada, setCameraLigada] = useState(false);
  const [digitado, setDigitado] = useState("");
  const [erro, setErro] = useState(null);
  const [lendoFoto, setLendoFoto] = useState(false);
  const [controles, setControles] = useState(null);
  const [zoom, setZoom] = useState(null);
  const [lanterna, setLanterna] = useState(false);
  const decodificar = useRef(null);
  const [repetido, setRepetido] = useState(null);
  // Enquanto o aviso de repetido está na tela, a câmera não lê outro.
  const pausado = useRef(false);

  const mudarZoom = (v) => {
    setZoom(v);
    controles?.trilha.applyConstraints({ advanced: [{ zoom: v }] }).catch(() => {});
  };
  const alternarLanterna = () => {
    const ligar = !lanterna;
    setLanterna(ligar);
    controles?.trilha.applyConstraints({ advanced: [{ torch: ligar }] }).catch(() => {});
  };

  // Todo código lido passa por aqui: repetido mostra o aviso, novo segue.
  const receber = (lido) => {
    const onde = boletoJaLancado(boletos, lido.linha_digitavel);
    if (!onde) { aoLer(lido); return; }
    pausado.current = true;
    navigator.vibrate?.([300, 120, 300, 120, 300]);
    setRepetido({ lido, onde });
  };
  const lerOutro = () => { setRepetido(null); setDigitado(""); pausado.current = false; };
  const receberRef = useRef(receber);
  useEffect(() => { receberRef.current = receber; });

  const obterDecodificador = () => {
    if (!decodificar.current) decodificar.current = criarDecodificador();
    return decodificar.current;
  };

  useEffect(() => {
    let ativo = true;
    let fluxo = null;
    let espera = null;

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraErro("Este aparelho não deixa usar a câmera aqui. Tire uma foto do código ou digite os números.");
        return;
      }
      try {
        fluxo = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 2560 }, height: { ideal: 1440 } }, audio: false,
        });
      } catch {
        if (ativo) setCameraErro("Não consegui abrir a câmera (permissão negada ou sem câmera). Tire uma foto do código ou digite os números.");
        return;
      }
      if (!ativo) { fluxo.getTracks().forEach((t) => t.stop()); return; }
      const trilha = fluxo.getVideoTracks()[0];
      const recursos = trilha.getCapabilities?.() ?? {};
      // Foco contínuo: sem ele, alguns celulares ficam com o código embaçado.
      if (recursos.focusMode?.includes("continuous")) trilha.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
      setControles({
        trilha,
        zoom: recursos.zoom ? { min: recursos.zoom.min, max: Math.min(recursos.zoom.max, 5), passo: recursos.zoom.step || 0.1 } : null,
        lanterna: Boolean(recursos.torch),
      });
      video.current.srcObject = fluxo;
      await video.current.play().catch(() => {});
      setCameraLigada(true);
      let ler;
      try {
        if (!decodificar.current) decodificar.current = criarDecodificador();
        ler = await decodificar.current;
      } catch {
        if (ativo) setCameraErro("Não consegui carregar o leitor de código (sem internet?). Digite os números do boleto.");
        return;
      }
      let vez = 0;

      const tentar = async () => {
        if (!ativo) return;
        if (pausado.current) { espera = setTimeout(tentar, 300); return; }
        try {
          // Uma faixa por vez: a tela não trava e as duas posições são testadas.
          const lido = boletoValido(await ler(video.current, [FAIXAS_CAMERA[vez++ % FAIXAS_CAMERA.length]]));
          if (lido && ativo) {
            navigator.vibrate?.(80);
            receberRef.current(lido);
            espera = setTimeout(tentar, 300);
            return;
          }
        } catch { /* quadro ruim: tenta o próximo */ }
        espera = setTimeout(tentar, 150);
      };
      tentar();
    })();

    return () => {
      ativo = false;
      clearTimeout(espera);
      fluxo?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const lerFoto = async (e) => {
    const arquivo = e.target.files?.[0];
    e.target.value = "";
    if (!arquivo) return;
    setLendoFoto(true);
    setErro(null);
    try {
      const img = await abrirImagem(arquivo);
      const ler = await obterDecodificador();
      const lido = boletoValido(await ler(img, FAIXAS_FOTO));
      URL.revokeObjectURL(img.src);
      if (lido) receber(lido);
      else setErro("Não achei o código de barras nessa foto. Tire de perto, com o boleto deitado e as barras bem nítidas — ou digite os números.");
    } catch (err) {
      setErro(err.message);
    } finally {
      setLendoFoto(false);
    }
  };

  const usarDigitado = () => {
    const lido = lerCodigoBoleto(digitado);
    if (lido.erro) setErro(lido.erro);
    else receber(lido);
  };

  return (
    <Modal title="Ler boleto" onClose={aoFechar}>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {repetido && (
          <div role="alert" style={{ border: `2px solid ${COLORS.vermelho}`, background: "#FFEBEE", borderRadius: 10, padding: 12, display: "flex", flexDirection: "column", gap: 6, fontSize: 14, color: COLORS.cinzaEscuro }}>
            <b style={{ fontSize: 16 }}>⚠️ Boleto repetido!</b>
            <span>Este boleto {repetido.onde} Confira para não pagar duas vezes.</span>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
              <Btn onClick={lerOutro}>Ler outro boleto</Btn>
              <Btn variant="secondary" onClick={() => aoLer(repetido.lido)}>Abrir o que já está lançado</Btn>
            </div>
          </div>
        )}
        {!cameraErro && (
          <div className="cc-leitor-video">
            <video ref={video} playsInline muted />
            <div className="cc-leitor-mira" />
            {!cameraLigada && <span className="cc-leitor-status">Abrindo a câmera…</span>}
          </div>
        )}
        {(controles?.zoom || controles?.lanterna) && (
          <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            {controles.zoom && (
              <label style={{ display: "flex", alignItems: "center", gap: 8, flex: 1, minWidth: 180, fontSize: 13, fontWeight: 600, color: COLORS.cinza }}>
                <span>Zoom</span>
                <input type="range" min={controles.zoom.min} max={controles.zoom.max} step={controles.zoom.passo}
                  value={zoom ?? controles.zoom.min} onChange={(e) => mudarZoom(Number(e.target.value))}
                  style={{ flex: 1, accentColor: COLORS.verde }} />
              </label>
            )}
            {controles.lanterna && (
              <Btn variant={lanterna ? "primary" : "secondary"} onClick={alternarLanterna}>
                {lanterna ? "Apagar lanterna" : "Lanterna"}
              </Btn>
            )}
          </div>
        )}
        <p style={{ margin: 0, fontSize: 13, color: COLORS.cinza, lineHeight: 1.5 }}>
          {cameraErro ?? "Aponte para o código de barras com as barras atravessando o retângulo de ponta a ponta, a uns 10–15 cm, sem reflexo de luz. Se não ler, chegue um pouco mais perto ou use o zoom. Quando ler, o celular vibra e já abre o boleto preenchido."}
        </p>

        <label style={estiloArquivo}>
          <Icon name="camera" size={16} color={COLORS.cinzaEscuro} /> {lendoFoto ? "Procurando o código…" : "Tirar / escolher foto do código"}
          <input type="file" accept="image/*" capture="environment" hidden onChange={lerFoto} disabled={lendoFoto} />
        </label>

        <div style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
          <div style={{ flex: 1, minWidth: 220 }}>
            <Input label="Ou digite / cole a linha digitável" inputMode="numeric"
              placeholder="00000.00000 00000.000000 00000.000000 0 00000000000000"
              value={digitado} onChange={(e) => { setDigitado(e.target.value); setErro(null); }}
              onKeyDown={(e) => e.key === "Enter" && usarDigitado()} />
          </div>
          <Btn icon="check" onClick={usarDigitado} disabled={!digitado.trim()}>Usar</Btn>
        </div>
        {erro && <div role="alert" style={{ background: "#FFEBEE", color: COLORS.vermelho, borderRadius: 8, padding: "9px 12px", fontSize: 13 }}>{erro}</div>}
      </div>
    </Modal>
  );
}
