import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { abrirChrome } from "./chrome.mjs";
import { lerCalendario } from "./calendario.mjs";
import { varrerSalvas, destinosParaReler, destinosDoDia } from "./salvas.mjs";
import { lerMenorPreco } from "./confirmar.mjs";
import { etapa, postar } from "./enviar.mjs";
import { melhoresPares } from "./pares.mjs";
import { buscar as buscarTudo, confirmarEmParalelo, semPrecos } from "./busca.mjs";
import { verificar as verificarJanela } from "./verificar.mjs";
import { agente as rodarAgente } from "./agente.mjs";
import * as v from "./validar.mjs";

const t0 = Date.now();
const log = (s) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s] ${s}`);
const [comando, ...a] = process.argv.slice(2);
const agora = () => new Date().toISOString();
// Onde o Google foi lido: o IP do PC do Rafael (Brasil) vê as ofertas de agência que ele vê; o do GitHub, não.
const leitura = process.env.RUNNER_ENVIRONMENT === "self-hosted" ? "pc" : "nuvem";

// calendario <job> <origem> <destino> <ida|volta> <arquivo.json>
//   "ida" lê origem->destino; "volta" lê destino->origem. O resultado vai ao Worker na ordem da busca.
async function calendario([job, origem, destino, sentido, arquivo]) {
  v.job(job); v.rota(origem, "origem"); v.rota(destino, "destino");
  if (sentido !== "ida" && sentido !== "volta") throw new Error("entrada inválida: sentido");
  await etapa(job, sentido).catch((e) => log(`aviso: etapa não enviada (${e.message})`));
  const chrome = await abrirChrome();
  try {
    const [de, para] = sentido === "ida" ? [origem, destino] : [destino, origem];
    const r = await lerCalendario(chrome, de, para, { log });
    if (!r.cobertura) { await etapa(job, "erro", semPrecos(r, de, para)).catch(() => {}); throw new Error("sem preços do Google"); }
    if (arquivo) writeFileSync(arquivo, JSON.stringify({ origem, destino, sentido, dias: r.dias }));
    await postar("/api/varredura/resultado", { job, tipo: "calendario", origem, destino, sentido, dias: r.dias, cobertura: r.cobertura, leitura, lidoEm: agora() });
    log(`${sentido} enviado: ${r.cobertura} dias${r.completo ? "" : " (cobertura incompleta)"}`);
  } finally { await chrome.fechar(); }
}

// pares <dias> <margem> <ida.json> <volta.json>  -> escreve matriz e tem em $GITHUB_OUTPUT
function pares([dias, margem, arqIda, arqVolta]) {
  v.inteiro(dias, 0, 35, "dias"); v.inteiro(margem, 0, 10, "margem");
  if (Number(dias) === 0) { // busca sem duração (ex.: só ida): não há par para confirmar
    const vazio = "tem=false\nmatriz={\"include\":[]}\n";
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, vazio); else console.log(vazio);
    return;
  }
  const ida = JSON.parse(readFileSync(arqIda, "utf8")).dias;
  const volta = JSON.parse(readFileSync(arqVolta, "utf8")).dias;
  const melhores = melhoresPares(ida, volta, Number(dias), Number(margem), 3);
  log(`pares: ${JSON.stringify(melhores)}`);
  const saida = `tem=${melhores.length ? "true" : "false"}\nmatriz=${JSON.stringify({ include: melhores.map((p) => ({ ida: p.ida, volta: p.volta })) })}\n`;
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, saida); else console.log(saida);
}

// confirmar <job> <origem> <destino> <ida> <volta|->
async function confirmar([job, origem, destino, ida, volta]) {
  v.job(job); v.rota(origem, "origem"); v.rota(destino, "destino"); v.data(ida, "ida");
  if (volta && volta !== "-") v.data(volta, "volta");
  await etapa(job, "confirmando").catch(() => {});
  const chrome = await abrirChrome();
  try {
    const v = volta && volta !== "-" ? volta : "";
    const preco = await lerMenorPreco(chrome, { origem, destino, ida, volta: v }, { log });
    if (preco === null) throw new Error("não consegui ler o menor preço");
    log(`confirmado ${origem}>${destino} ${ida} ${v}: R$ ${preco}`);
    await postar("/api/varredura/resultado", { job, tipo: "confirmacao", origem, destino, ida, volta: v, preco, leitura, lidoEm: agora() });
  } finally { await chrome.fechar(); }
}

// salvas <origem>: varre os dois sentidos de cada destino de rotas.json; só envia leitura razoável
async function salvas([origem]) {
  v.iata(origem, "origem");
  const todos = JSON.parse(readFileSync(new URL("../rotas.json", import.meta.url), "utf8")).destinos;
  // DESTINOS (opcional): só estes, desde que estejam em rotas.json; vazio = a parte do dia no rodízio
  const pedidos = (process.env.DESTINOS || "").split(",").map((x) => x.trim().toUpperCase()).filter(Boolean);
  const destinos = pedidos.length ? todos.filter((d) => pedidos.includes(d)) : destinosDoDia(todos, new Date());
  log(`${origem}: ${destinos.length} de ${todos.length} destinos hoje (${destinos.join(",")})`);
  const job = `salvas-${new Date().toISOString().slice(0, 10)}`;
  const chrome = await abrirChrome();
  let ok = 0;
  let falha = null;
  const enviados = [];
  try {
    ok = await varrerSalvas({
      origem, destinos, log,
      ler: (de, para, opcoes) => lerCalendario(chrome, de, para, { log, ...opcoes }),
      enviar: async (destino, sentido, r) => {
        await postar("/api/varredura/resultado", { job, tipo: "calendario", origem, destino, sentido, dias: r.dias, cobertura: r.cobertura, leitura, lidoEm: agora() });
        enviados.push(`${destino}/${sentido}`);
      },
    });
  } catch (e) { falha = e; } finally { await chrome.fechar(); }
  // RELER_ARQ (salvas.yml): o último passo do workflow pede uma rodada nova desta origem, numa máquina nova.
  const reler = destinosParaReler({ origem, destinos, enviados });
  if (reler.length && process.env.RELER_ARQ) {
    writeFileSync(process.env.RELER_ARQ, reler.join(","));
    log(`${origem}: o Google recusou esta máquina; ${reler.length} destinos ficam para uma máquina nova`);
  }
  if (falha) throw falha;
  if (!ok) process.exit(1);
}

// etapa <job> <nome> [detalhe]
async function etapaCmd([job, nome, detalhe]) {
  v.job(job);
  if (!["fila", "ida", "volta", "confirmando", "pronto", "erro"].includes(nome)) throw new Error("entrada inválida: etapa");
  await etapa(job, nome, detalhe);
}

// matriz-pares "ida|volta,ida|volta"  -> escreve matriz em $GITHUB_OUTPUT (até 3 pares, já validados)
function matrizPares([pares]) {
  const include = v.pares(pares).map((p) => ({ ida: p.ida, volta: p.volta || "-" }));
  const saida = `matriz=${JSON.stringify({ include })}\n`;
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, saida); else console.log(saida);
}

// buscar <job> <origem> <destino> <dias> <margem>: a busca inteira num job só (ida e volta em paralelo e confirmações)
async function buscarCmd([job, origem, destino, dias, margem]) {
  v.job(job); v.rota(origem, "origem"); v.rota(destino, "destino");
  await buscarTudo({ job, origem, destino, dias: v.inteiro(dias, 0, 35, "dias"), margem: v.inteiro(margem, 0, 10, "margem"), log, leitura });
}

// confirmar-pares <job> <origem> <destino> "ida|volta,ida|volta" (até 4, em paralelo)
async function confirmarPares([job, origem, destino, pares]) {
  v.job(job); v.rota(origem, "origem"); v.rota(destino, "destino");
  const lista = v.pares(pares);
  await etapa(job, "confirmando").catch(() => {});
  try { await confirmarEmParalelo({ job, origem, destino, pares: lista, log, leitura }); }
  catch (e) { await etapa(job, "erro", e.message.slice(0, 190)).catch(() => {}); throw e; }
  await etapa(job, "pronto").catch(() => {});
}

// verificar <job> <origem> <destino>: verifica os pares que o Worker escolheu para o job (janela de datas)
async function verificarCmd([job, origem, destino]) {
  await verificarJanela({ job, origem, destino, log, leitura });
}

// agente: fica pedindo trabalho ao Worker (PC do Rafael). Não termina sozinho; o process.exit abaixo só roda se ele cair.
async function agenteCmd() { await rodarAgente({ log }); }

const comandos = { agente: agenteCmd, verificar: verificarCmd, calendario, pares, confirmar, salvas, etapa: etapaCmd, "matriz-pares": matrizPares, buscar: buscarCmd, "confirmar-pares": confirmarPares };
if (!comandos[comando]) { console.error("uso: cli.mjs calendario|pares|confirmar|salvas ..."); process.exit(2); }
try { await comandos[comando](a); process.exit(0); }
catch (e) { console.error("ERRO:", e.message); process.exit(1); }
