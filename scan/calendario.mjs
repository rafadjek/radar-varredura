import { dormir } from "./chrome.mjs";
import { rotaConfere } from "./pagina.mjs";
import { ErroBloqueio, paginaBloqueada } from "./navegador.mjs";
import { construirTfs } from "./tfs.mjs";

// Funções que rodam DENTRO da página do Google Voos (por isso não usam nada deste arquivo).
function temAba() {
  const n = (s) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return !![...document.querySelectorAll("[role=tab]")].find((e) => n(e.textContent).startsWith("menores pre"));
}
// O Google disse com todas as letras que não há voo (rota sem operação, como SJK>GRU): repetir não adianta.
function semVoos() {
  if (!document.body) return false; // página ainda carregando
  const t = (document.body.innerText || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return t.includes("nao ha nenhum voo para sua pesquisa");
}
// A página abriu na rota certa, mas o Google não entregou os voos ("Nenhum resultado encontrado. Algo deu errado.").
// Capturado em 30/11/2026 num executor do GitHub: sem captcha, varia por máquina e costuma vir em sequência.
function erroDoGoogle() {
  if (!document.body) return false;
  const t = (document.body.innerText || "").toLowerCase();
  return t.includes("nenhum resultado encontrado") && t.includes("algo deu errado");
}
function endereco() { return location.href; }
function abrirSeletor() {
  const el = [...document.querySelectorAll("input")].find((e) => /partida/i.test(e.getAttribute("aria-label") || "") && e.getBoundingClientRect().width > 0);
  if (!el) return false;
  el.click(); el.focus();
  return true;
}
// O Google guarda as 365 células no HTML e o preço exato no aria-label (o texto mostra o valor arredondado).
function lerCelulas() {
  return [...document.querySelectorAll("[data-iso]")].map((e) => {
    const p = e.querySelector('[aria-label*="Reais brasileiros"]');
    const m = p && p.getAttribute("aria-label").match(/([0-9][0-9.]*) Reais/);
    return [e.getAttribute("data-iso"), m ? Number(m[1].split(".").join("")) : null];
  });
}
function avancar() {
  const visivel = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const cel = [...document.querySelectorAll("[data-iso]")].find(visivel);
  let c = cel;
  for (let i = 0; i < 12 && c && c.getAttribute("role") !== "dialog"; i++) c = c.parentElement;
  const seta = [...(c || document).querySelectorAll("button,[role=button]")].filter(visivel)
    .filter((e) => /pr[oó]xim|avan[cç]|next|seguinte/i.test(e.getAttribute("aria-label") || "")).pop();
  if (!seta) return false;
  seta.click();
  return true;
}

export const DIAS_ESPERADOS = 330;
const COBERTURA_MINIMA = 0.9;

// O calendário chega pela rede: o seletor de datas pede `GetCalendarPicker` (61 dias no 1º pedido, depois 1 mês por
// clique; ~0,15 s cada) e a resposta traz o preço exato de cada dia. Medido em 02/12/2026: esperar a tela entre cliques
// gastava 51 s por sentido; esperando a resposta, cada mês leva ~1,3 s. A tela (aria-label) continua lida como reserva.
const RE_CALENDARIO = /GetCalendarPicker/;

// Resposta do RPC (formato batchexecute: ")]}'", tamanho, linha JSON...) -> { "AAAA-MM-DD": preço }. Formato
// inesperado devolve {} (a leitura pela tela cobre).
export function precosDoRpc(corpo) {
  const dias = {};
  for (const linha of String(corpo || "").split("\n")) {
    if (!linha.startsWith('[["wrb.fr"')) continue;
    let interno;
    try { interno = JSON.parse(JSON.parse(linha)[0][2]); } catch { continue; }
    for (const item of Array.isArray(interno?.[1]) ? interno[1] : []) {
      const iso = item?.[0];
      const preco = item?.[2]?.[0]?.[1];
      if (typeof iso === "string" && /^\d{4}-\d{2}-\d{2}$/.test(iso) && Number.isInteger(preco) && preco > 0) dias[iso] = preco;
    }
  }
  return dias;
}

// Liga o ouvinte de rede do navegador (só o de abrirChrome tem `ouvir`; a página falsa dos testes, não).
// `respostas` conta quantas respostas do calendário chegaram, para a leitura clicar o próximo mês logo depois.
// Cada pedido leva o número da tentativa em que saiu (`estado.tentativa`): resposta atrasada de outra tentativa é ignorada.
async function ouvirCalendario(chrome, aoLer) {
  if (typeof chrome.ouvir !== "function") return null;
  const estado = { respostas: 0, pedidos: new Map(), tentativa: 0 };
  const desligar = chrome.ouvir(async (m) => {
    const p = m.params || {};
    if (m.method === "Network.requestWillBeSent" && RE_CALENDARIO.test(p.request?.url || "")) estado.pedidos.set(p.requestId, estado.tentativa);
    else if ((m.method === "Network.loadingFinished" || m.method === "Network.loadingFailed") && estado.pedidos.has(p.requestId)) {
      const tentativa = estado.pedidos.get(p.requestId);
      estado.pedidos.delete(p.requestId);
      if (m.method === "Network.loadingFinished") {
        const r = await chrome.cmd("Network.getResponseBody", { requestId: p.requestId }).catch(() => null);
        const corpo = r?.result?.base64Encoded ? Buffer.from(r.result.body, "base64").toString("utf8") : r?.result?.body;
        aoLer(precosDoRpc(corpo), tentativa);
      }
      estado.respostas++;
    }
  });
  await chrome.cmd("Network.enable");
  return { estado, desligar };
}

// Espera chegar uma resposta nova do calendário (depois de `antes`), até `limiteMs`. true = chegou.
async function esperarResposta(rede, antes, limiteMs) {
  const inicio = Date.now();
  while (Date.now() - inicio < limiteMs) {
    if (rede.estado.respostas > antes) return true;
    await dormir(100);
  }
  return false;
}

export function urlSoIda(origem, destino, data) {
  const tfs = construirTfs({ origem, destino, ida: data, volta: "" });
  return `https://www.google.com/travel/flights?tfs=${encodeURIComponent(tfs)}&hl=pt-BR&gl=BR&curr=BRL`;
}

// O Google guarda os preços já carregados no HTML, então a contagem só cresce quando o mês novo chega.
// Espera a contagem passar de `minimo` e estabilizar; se nada novo vier (fim do período), desiste no limite.
async function esperarMes(chrome, minimo, limiteMs = 9000) {
  const inicio = Date.now();
  let anterior = -1;
  let n = minimo;
  while (Date.now() - inicio < limiteMs) {
    await dormir(350);
    n = (await chrome.avaliar(lerCelulas)).filter(([, p]) => p !== null).length;
    if (n > minimo && n === anterior) return n;
    anterior = n;
  }
  return n;
}

// Meses sem (quase) preço entre `desde` (padrão: a primeira data lida) e o último mês lido, que pode ser parcial
// e por isso não conta. O Google às vezes não devolve uma janela; essas faltas pedem leitura de novo.
export function mesesVazios(dias, desde) {
  const datas = Object.keys(dias).sort();
  if (!datas.length) return [];
  const porMes = {};
  for (const d of datas) porMes[d.slice(0, 7)] = (porMes[d.slice(0, 7)] || 0) + 1;
  const inicio = desde && desde < datas[0] ? desde : datas[0];
  let [a, m] = inicio.slice(0, 7).split("-").map(Number);
  const [fa, fm] = datas.at(-1).slice(0, 7).split("-").map(Number);
  const vazios = [];
  while (a < fa || (a === fa && m < fm)) {
    const chave = `${a}-${String(m).padStart(2, "0")}`;
    let exigidos = 8;
    if (inicio.slice(0, 7) === chave) exigidos = Math.min(8, new Date(Date.UTC(a, m, 0)).getUTCDate() - Number(inicio.slice(8, 10)) + 1);
    if ((porMes[chave] || 0) < exigidos) vazios.push(chave);
    m++; if (m > 12) { m = 1; a++; }
  }
  return vazios;
}

function anterior() {
  const visivel = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const cel = [...document.querySelectorAll("[data-iso]")].find(visivel);
  let c = cel;
  for (let i = 0; i < 12 && c && c.getAttribute("role") !== "dialog"; i++) c = c.parentElement;
  const seta = [...(c || document).querySelectorAll("button,[role=button]")].filter(visivel)
    .filter((e) => /anterior|voltar|previous/i.test(e.getAttribute("aria-label") || "")).shift();
  if (!seta) return false;
  seta.click();
  return true;
}

// Espera a contagem de preços ficar igual por alguns instantes (primeira tela e passadas de reparo).
async function esperarEstavel(chrome, limiteMs = 8000, iguais = 4) {
  const inicio = Date.now();
  let anteriorN = -1;
  let seguidas = 0;
  while (Date.now() - inicio < limiteMs) {
    await dormir(350);
    const n = (await chrome.avaliar(lerCelulas)).filter(([, p]) => p !== null).length;
    seguidas = n === anteriorN ? seguidas + 1 : 0;
    anteriorN = n;
    if (n > 0 && seguidas >= iguais) return n;
  }
  return Math.max(anteriorN, 0);
}

// Calendário só ida de um sentido (origem -> destino), até ~11 meses. Soma o que cada tentativa trouxe.
// Devolve { dias, cobertura, completo, motivo, feitas }: `motivo` é o da última página sem resultado ("erro_google",
// "sem_voos", "sem_resultados" ou null) e `feitas` é quantas vezes a página foi aberta. Captcha/"sorry" = ErroBloqueio.
// `pararNoErro`: no "Algo deu errado" devolve na hora, para quem chama tentar mais tarde (rotas salvas).
// `cancelado()` verdadeiro = outra parte da busca já falhou (ex.: a volta não tem voo), então ler mais não serve.
// Repetir só vale enquanto traz dia novo: rota de poucos voos (ex.: SAO>SJK, 280 de 330 dias) nunca completa o
// calendário, e repetir sem ganho gastava 3 leituras de ~2 min (e consultas ao Google) à toa.
export async function lerCalendario(chrome, origem, destino, { log = () => {}, tentativas = 3, hoje = new Date(), cancelado = () => false, pararNoErro = false } = {}) {
  const base = new Date(hoje.getTime() + 30 * 86400000).toISOString().slice(0, 10);
  const desde = hoje.toISOString().slice(0, 10);
  const ultimoDia = new Date(hoje.getTime() + (DIAS_ESPERADOS - 2) * 86400000).toISOString().slice(0, 10);
  const dias = {};
  const lerTudo = async () => { for (const [iso, p] of await chrome.avaliar(lerCelulas)) if (p !== null) dias[iso] = p; };
  // Preços da rede de cada tentativa ficam num rascunho até a página provar que é desta rota (rotaConfere).
  let rascunho = {};
  let rotaCerta = false;
  let ultimoDaTentativa = ""; // data mais à frente lida pela rede NESTA tentativa (as anteriores não contam)
  let tentativaAtual = 0;
  const rede = await ouvirCalendario(chrome, (lidos, tentativa) => {
    if (tentativa !== tentativaAtual) return;
    Object.assign(rotaCerta ? dias : rascunho, lidos);
    for (const iso of Object.keys(lidos)) if (iso > ultimoDaTentativa) ultimoDaTentativa = iso;
  }).catch(() => null);
  try {
  let completo = false;
  let motivo = null;
  let feitas = 0;
  for (let t = 1; t <= tentativas && !completo; t++) {
    if (cancelado()) { log(`${origem}>${destino}: leitura cancelada (a outra perna da busca falhou)`); break; }
    const antesDaTentativa = Object.keys(dias).length;
    // O Google estranha recargas seguidas; o erro é visto em segundos, então espera mais para não subir o ritmo.
    if (t > 1) await dormir(motivo === "erro_google" ? 60000 : 20000);
    if (cancelado()) { log(`${origem}>${destino}: leitura cancelada (a outra perna da busca falhou)`); break; }
    const respostasAntes = rede ? rede.estado.respostas : 0; // o 1º pedido pode sair antes de o seletor abrir
    if (rede) rede.estado.tentativa = t;
    tentativaAtual = t;
    rascunho = {};
    rotaCerta = false;
    ultimoDaTentativa = "";
    await chrome.navegar(urlSoIda(origem, destino, base));
    feitas++;
    motivo = null;
    let ok = false;
    let nenhum = false;
    let errosSeguidos = 0; // 3 leituras seguidas com a mensagem, para não confundir com um instante do carregamento
    for (let i = 0; i < 45 && !ok && !nenhum && errosSeguidos < 3 && !cancelado(); i++) {
      await dormir(1000);
      if (paginaBloqueada(await chrome.avaliar(endereco).catch(() => ""))) throw new ErroBloqueio(`${origem}>${destino}`);
      ok = await chrome.avaliar(temAba);
      if (!ok) errosSeguidos = (await chrome.avaliar(erroDoGoogle).catch(() => false)) ? errosSeguidos + 1 : 0;
      if (!ok && i >= 3) nenhum = await chrome.avaliar(semVoos).catch(() => false); // dá 3 s para a página assentar antes de acreditar
    }
    if (cancelado()) continue; // o começo da próxima volta registra o cancelamento
    if (nenhum) { motivo = "sem_voos"; log(`${origem}>${destino}: o Google diz que não há voo nesta rota`); break; }
    if (!ok && errosSeguidos >= 3) {
      motivo = "erro_google";
      log(`${origem}>${destino}: tentativa ${t}, o Google respondeu "Algo deu errado"`);
      if (pararNoErro) break;
      continue;
    }
    if (!ok || !(await chrome.avaliar(abrirSeletor))) { motivo = "sem_resultados"; log(`${origem}>${destino}: tentativa ${t} sem resultados do Google`); continue; }
    if (!(await chrome.avaliar(rotaConfere, origem, destino))) { log(`${origem}>${destino}: a página do Google não é desta rota, tentativa ${t} descartada`); continue; }
    rotaCerta = true;
    Object.assign(dias, rascunho);
    // Com a rede: espera a resposta de cada mês e clica o próximo logo depois. Sem resposta no prazo, cai na espera
    // pela tela (o jeito antigo), que também cobre o fim do período (o Google para de responder depois de ~11 meses).
    const comRede = rede && (await esperarResposta(rede, respostasAntes, 15000));
    let n = comRede ? 0 : await esperarEstavel(chrome, 15000, 6); // primeira tela: os preços dos 2 primeiros meses demoram
    for (let pag = 0; pag < 12 && !cancelado(); pag++) {
      await lerTudo();
      const antes = rede ? rede.estado.respostas : 0;
      if (!(await chrome.avaliar(avancar))) break;
      // Clicar os meses em sequência curta não funciona: o Google só carrega as janelas que ficam na tela.
      if (comRede) {
        if (await esperarResposta(rede, antes, 5000)) {
          await dormir(150);
          if (ultimoDaTentativa >= ultimoDia) break; // já chegou o último mês que o Google vende
          continue;
        }
        // Resposta atrasada: espera pela tela; se nem ela trouxer preço novo, é o fim do período.
        const naTela = async () => (await chrome.avaliar(lerCelulas)).filter(([, p]) => p !== null).length;
        const antesTela = await naTela();
        if ((await esperarMes(chrome, antesTela)) <= antesTela) break;
      }
      else n = await esperarMes(chrome, n);
    }
    await lerTudo();
    // Reparo no mesmo calendário (sem recarregar o Google): volta ao início e reavança, pedindo de novo as janelas que faltam.
    let antesDoReparo = -1;
    for (let reparo = 1; reparo <= 2 && mesesVazios(dias, desde).length && !cancelado(); reparo++) {
      if (Object.keys(dias).length === antesDoReparo) { log(`${origem}>${destino}: o reparo não trouxe dia novo, parando`); break; }
      antesDoReparo = Object.keys(dias).length;
      log(`${origem}>${destino}: reparo ${reparo}, meses vazios: ${mesesVazios(dias, desde).join(",")}`);
      for (let k = 0; k < 12 && (await chrome.avaliar(anterior)); k++) { await esperarEstavel(chrome, 5000, 3); await lerTudo(); }
      for (let k = 0; k < 12; k++) {
        await esperarEstavel(chrome, 5000, 3);
        await lerTudo();
        if (!(await chrome.avaliar(avancar))) break;
      }
      await lerTudo();
    }
    const cobertura = Object.keys(dias).length;
    const vazios = mesesVazios(dias, desde);
    completo = cobertura >= DIAS_ESPERADOS * COBERTURA_MINIMA && !vazios.length;
    log(`${origem}>${destino}: tentativa ${t}, ${cobertura} dias com preço${vazios.length ? `, meses vazios: ${vazios.join(",")}` : ""}`);
    if (!completo && t > 1 && cobertura === antesDaTentativa) { log(`${origem}>${destino}: a releitura não trouxe dia novo, parando`); break; }
  }
  return { dias, cobertura: Object.keys(dias).length, completo, motivo, feitas };
  } finally { if (rede) rede.desligar(); }
}
