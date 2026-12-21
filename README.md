# radar-varredura

Leitor do Google Voos usado pelo RadarPassagens (https://radarpassagens.pages.dev). Roda no GitHub Actions: um Chrome sem interface abre o Google Voos com `gl=BR`, lê o calendário de preços (só ida, ~330 dias) e a aba "Menores preços" do par de datas, e envia o resultado ao Worker do site.

Não há chave de API paga. A varredura diária e a busca normal rodam nos executores hospedados do GitHub (`ubuntu-latest`); só a busca rápida usa o agente do PC. **O repositório é público (desde 2026-11-27)**: não há segredos no código (`WORKER_URL` e `INGEST_SECRET` são secrets do repositório e não aparecem nem em forks), e repositório público tem minutos de Actions ilimitados, o que as rotas salvas (~115 min por dia) exigem. Até 2026-11-27 a leitura preferia executores no PC do Rafael (IP brasileiro residencial); o teste do dia mostrou que o que mudava o preço era o navegador, não o IP, e os executores do PC foram desligados.

**Edge, não Chrome:** os fluxos `buscar`, `confirmar`, `verificar` e `salvas` instalam o Microsoft Edge no executor e usam `CHROME_BIN=microsoft-edge`. Teste de 27/11/2026, mesmas rotas e datas: o Edge no GitHub (IP dos EUA) leu o mesmo preço do PC em 5 de 5 rotas lidas (GRU>JDO deu R$ 723 contra R$ 725); o Chrome lia mais caro. O 1º passo de cada fluxo lê os arquivos do Edge em paralelo, porque o disco da máquina nova vem frio e a primeira abertura levava de 2 a 47 s (medido com `diag-edge.yml`, que só abre about:blank, sem Google). Ressalva: do IP dos EUA 2 de 7 rotas não leram na primeira rodada (GRU>BSB nunca leu em 3 tentativas), enquanto uma VM em São Paulo (datacenter) e o PC leram as 7. Falha aparece como cobertura baixa, nunca como preço inventado. Se isso incomodar no dia a dia, o caminho é um servidor no Brasil (a partir de ~R$ 30 por mês), ainda não contratado.

- `.github/workflows/buscar.yml`: uma busca sob demanda (ida e volta em paralelo, depois confirma os 3 melhores pares).
- `.github/workflows/confirmar.yml`: só confirma até 3 pares.
- `.github/workflows/salvas.yml`: varre as rotas de `rotas.json` (disparado uma vez ao dia pelo Worker).
- Varredura diária (`salvas.yml`, `rotas.json`): GRU, CGH e VCP. SAO saiu em 02/12/2026: o Worker monta o calendário de SAO com o menor preço do dia entre os três (medido: igual em 330 de 330 dias).
- `scan/`: Chrome via CDP (`chrome.mjs`), calendário (`calendario.mjs`: lê a resposta `GetCalendarPicker` da rede e clica o próximo mês assim que ela chega, ~20 s por sentido; a tela fica de reserva), preço confirmado (`confirmar.mjs`), envio ao Worker (`enviar.mjs`), escolha dos pares (`pares.mjs`), linha de comando (`cli.mjs`).

Teste local (Edge/Chrome instalado): `CHROME_BIN="caminho do msedge.exe" node scan/cli.mjs calendario teste GRU JDO ida saida.json` (sem `WORKER_URL`, só mostra o que enviaria). Testes: `node --test test/`.

Ler o Google Voos por navegador automatizado é de uso pessoal e volume baixo; se o Google mudar a página, as leituras falham de forma explícita (cobertura baixa), nunca com preço inventado.

## Leitor com abas e verificação de janela (Fase 3)
- `scan/navegador.mjs` + `scan/leitor.mjs`: um navegador com várias abas (`ABAS`, padrão 3, máx 6); o preço só vale quando a resposta `GetShoppingResults` do Google termina (plano B: 20 s + 12 s estável); página "sorry"/captcha para tudo (`ErroBloqueio`). `LEITOR=antigo` volta ao leitor de um navegador por par.
- `scan/verificar.mjs` + `.github/workflows/verificar.yml`: `cli verificar <job> <origem> <destino>` pega os pares do Worker (`GET /api/varredura/job/<id>`) e entrega os preços em lotes (`POST /api/varredura/lote`).
- `scan/medir.mjs` e `scan/ab.mjs`: medições locais (gastam consultas ao Google; poucas e espaçadas). Resultados em `apoio/plans/2026-11-21-f30-medicao.md` (projeto monitor-milhas).
- O perfil temporário do navegador é apagado ao fechar.

## Rotas salvas e erros do Google (2026-11-30)
- **Rodízio em teste (21/12/2026):** desde 17/12 o Google recusa quase tudo (9 de 108 trechos em 21/12). `salvas` agora lê 1/3 dos destinos por dia nas três origens (36 trechos; `destinosDoDia`) e não repete mais em outra máquina: o que está escrito abaixo sobre a rodada nova valeu até 20/12. Conferir em 24/12: se voltar a ler, manter; se não, rever a fonte. `DESTINOS` preenchido ignora o rodízio.
- `scan/salvas.mjs`: quando o Google responde "Algo deu errado", o trecho vai para o fim da fila e ganha até 2 voltas, cada uma depois de 10 min (desde 03/12/2026; com 1 volta só GRU ficou em 30/36). Trecho que leu só parte antes do erro também volta. Espera 60 s após cada erro; 6 seguidos = pausa de 10 min; 12 seguidos = para a origem. Uma leitura sem esse erro zera a contagem. Quando a origem lê menos da metade dos trechos (o Google recusou a máquina inteira: GRU 0/36 em 05/12/2026 e 1/36 em 07/12; relida em outra máquina, 36 e 33), o leitor grava os destinos sem leitura e o último passo de `salvas.yml` dispara a mesma origem de novo numa máquina nova, só com esses destinos e uma vez só (`repeticao=1`). Testado em 07/12 com leitura falsa, sem Google.
- Captcha (`ErroBloqueio`) para na hora. Sem troca de IP, de máquina ou disfarce. O que não foi lido mantém o dado anterior.
- Menos de 80% dos trechos atualizados gera um alerta na execução do GitHub (se a origem não parar por captcha); nenhum atualizado = execução com erro.
- Na busca sob demanda, a espera depois desse erro é de 60 s. Se uma perna falha, a outra para.

## Busca rápida (2026-11-28)
`scan/rapida.mjs` (job `rapida`, pego pelo agente do PC), `scan/leitorHttp.mjs` (leitura direta, ritmo, disjuntor), `scan/orcamento.mjs` (amostra e refino), `scan/aceite.mjs` (medições locais). Testes: `node --test test/` (95). O extrator só lê as listas de voos do bloco `ds:1`; ver a armadilha no CLAUDE.md do monitor-milhas.
