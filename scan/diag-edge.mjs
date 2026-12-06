// Diagnóstico: por que o Edge demora a abrir nas máquinas do GitHub? Só liga e desliga o navegador (about:blank),
// nunca abre o Google. Mede o tempo até a porta de depuração responder e guarda o que o Edge escreve no stderr.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BIN = process.env.CHROME_BIN || "microsoft-edge";
const BASE = ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--window-size=1400,1000", "--lang=pt-BR",
  "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"];
const VARIANTES = {
  atual: { flags: [], env: {} },
  senha_basica: { flags: ["--password-store=basic"], env: {} },
  sem_dbus: { flags: [], env: { DBUS_SESSION_BUS_ADDRESS: "disabled:" } },
  primeira_vez: { flags: ["--no-first-run", "--no-default-browser-check", "--disable-component-update"], env: {} },
};
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

async function medir(nome) {
  const v = VARIANTES[nome];
  const perfil = mkdtempSync(join(tmpdir(), "perfil-"));
  const porta = 20000 + Math.floor(Math.random() * 20000);
  const t0 = Date.now();
  const rastrear = process.env.STRACE === "1" && !medir.rastreado; medir.rastreado ||= rastrear;
  const pre = rastrear ? ["strace", ["-f", "-tt", "-T", "-e", "trace=execve,openat,connect,poll,ppoll,futex,wait4,read,recvmsg,sendto,clone3,mmap", "-o", "/tmp/st.txt", BIN]] : [BIN, []];
  const proc = spawn(pre[0], [...pre[1], ...BASE, ...v.flags, `--remote-debugging-port=${porta}`, `--user-data-dir=${perfil}`, "about:blank"],
    { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, ...v.env } });
  const linhas = [];
  proc.stderr.on("data", (b) => { for (const l of String(b).split("\n")) if (l.trim()) linhas.push(`[${((Date.now() - t0) / 1000).toFixed(1)}s] ${l.slice(0, 220)}`); });
  let ok = false;
  while (!ok && Date.now() - t0 < 90000) {
    await dormir(200);
    try { ok = !!(await (await fetch(`http://127.0.0.1:${porta}/json/version`, { signal: AbortSignal.timeout(3000) })).json()).webSocketDebuggerUrl; } catch { /* subindo */ }
  }
  const s = ((Date.now() - t0) / 1000).toFixed(1);
  proc.kill("SIGKILL"); await dormir(500); rmSync(perfil, { recursive: true, force: true });
  console.log(`\n=== ${nome}: ${ok ? "subiu" : "NÃO subiu"} em ${s} s`);
  for (const l of linhas.slice(0, 25)) console.log("   " + l);
  return Number(s);
}

const ordem = (process.argv[2] || "atual,senha_basica,sem_dbus,primeira_vez,atual,senha_basica,sem_dbus,primeira_vez,atual").split(",");
const tempos = {};
for (const n of ordem) (tempos[n] ||= []).push(await medir(n));
console.log("\nRESUMO", JSON.stringify(tempos));
