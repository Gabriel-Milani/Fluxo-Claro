# Relatório técnico e de testes — FluxoClaro v2

## Diagnóstico

O repositório foi consultado na `main`, incluindo o schema inicial, migração anterior de PDFs, autenticação, recuperação, páginas públicas, painel, estilos e hospedagem estática. O código de produção usa Supabase Auth e associações `organization_members`; os recursos privados dependem de RLS.

Problemas identificados:

- `readings` tinha unicidade em local/recurso/mês e não distinguia instalação, ponto de consumo e medidor.
- Custo e documento estavam diretamente na leitura; não existia entidade de fatura.
- Totais agrupavam todos os registros de um recurso, sem possibilidade de excluir consumo já incluído no geral.
- Organização não tinha classificação nem modalidade de medição; a classificação antiga era do local.
- Não havia datas reais de leitura, cobertura individual, troca de medidor ou comparação segura entre geral e individuais.
- Upload e gravação eram separados, com limpeza apenas de melhor esforço e sem fila durável para recuperação.
- Edições e cadastro de organização precisavam diferenciar permissão de proprietário e administrador.

Não houve acesso administrativo ao Supabase de produção. Consultas sem sessão autenticada, mesmo sem solicitar linhas, retornaram HTTP 401 por ausência de permissão anônima. Isso não foi contornado nem houve alteração de permissões. O schema usado nos testes é o schema versionado mais a migração anterior dos PDFs; a migração nova valida suas pré-condições e deve ser revisada/testada no projeto real antes de uso.

## Arquitetura implementada

`organizations → locations → consumption_points → meters / readings → invoices`.

- Organização: tipo e modalidade de água no condomínio. As antigas ficam “Outro / Não informada”.
- Local: classificação física e arquivamento, preservando campos anteriores.
- Ponto: recurso, abrangência, modalidade de medição, concessionária/instalação padrão e vínculo opcional com geral. O MVP permite um nível de geral/subpontos; evita ciclos e estruturas ambíguas.
- Medidor: identidade e período de instalação/retirada. Troca não transfere nem apaga leituras.
- Leitura: consumo do período, origem, datas opcionais, ponto, medidor opcional e referência mensal. As datas se tornam necessárias quando se usa medidor ou cobertura completa.
- Fatura: entidade separada com referência, valor, concessionária, instalação e PDF privado. Neste MVP há uma fatura por leitura, com IDs coincidentes para preservar a estrutura de caminhos existente.
- Os campos de custo/PDF em `readings` permanecem como espelho para compatibilidade. Triggers sincronizam a entidade de fatura; somente seus metadados de concessionária/instalação são editáveis diretamente pelo papel autenticado.
- `fc_save_measurement` grava leitura e metadados da fatura em uma transação. Violações de integridade revertem ambas as operações.
- Chaves estrangeiras compostas validam organização/local/ponto/recurso/medidor. RLS das entidades novas usa os mesmos membros e papéis. RPCs públicas exigem sessão autenticada; triggers privilegiados não têm execução direta concedida aos usuários.
- `pdf_cleanup_queue` registra reservas antes do upload e caminhos antigos por trigger. A recuperação é idempotente e verifica se o caminho continua vinculado antes de apagar.
- `consumption.js` concentra as regras puras e testáveis de agregação, comparação e conciliação. Dados fictícios só aparecem em `tests/`.

Não há rateio automático. Pontos incluídos em um geral não são somados novamente, nem em consumo nem em custo. Somatórios de consumo com janelas de leitura diferentes são indisponíveis. Soma parcial de individuais é identificada; diferença depende de cobertura explicitamente confirmada naquele lançamento e de intervalos exatamente iguais.

## Arquivos

| Arquivo | Mudança |
|---|---|
| `app.js` | Carregador com fallback anterior à migração e tratamento de falha de inicialização. |
| `app-legacy.js` | Painel anterior preservado para a janela de atualização. |
| `app-v2.js` | Fluxos de organização, locais, pontos, medidores, leituras/faturas, análises, filtros e CSV. Reutiliza utilitários, autenticação e gráfico existentes. |
| `consumption.js` | Regras de cálculo, compatibilidade de períodos e validação. |
| `app.html`, `app.css` | Novos campos, navegação e painéis, mantendo identidade e responsividade. Elementos v2 ficam ocultos no modo legado. |
| `supabase/2026-11-27_modelo_consumo_v2.sql` | Migração transacional incremental com conferência de preservação. |
| `supabase/verificar_modelo_v2.sql` | Auditoria somente leitura para execução após instalar. |
| `tests/consumption.test.mjs` | Cenários e regras analíticas. |
| `tests/database.test.mjs` | Migração, integridade, transações, RLS, Storage e compatibilidade em PostgreSQL WASM. |
| `tests/ui.test.mjs` | Fluxo do navegador com adaptador de testes e verificação responsiva. |
| `tests/fixtures/pdf-v1.sql` | Migração anterior apenas como fixture para reproduzir o banco pré-v2. |
| `package.json`, `package-lock.json`, `.gitignore` | Dependências somente de desenvolvimento e comandos reproduzíveis. |
| `docs/ATUALIZACAO_V2.md` | Guia Supabase/Netlify, operação, limitações e validações reais pendentes. |

Landing page, demais páginas públicas, Supabase URL/chave pública, autenticação, recuperação de senha e configuração de hospedagem não foram alteradas.

## Testes executados

Ambiente: Node.js 24, PGlite 0.6.1 (PostgreSQL em WASM), Playwright 1.65.1 com Chrome local em modo headless. Não há dependências novas em tempo de execução no navegador.

```sh
npm ci
npm test
npm run test:ui
```

Em uma máquina sem Chrome, use `npx playwright install chromium` antes do teste de UI. Pode-se configurar `PLAYWRIGHT_CHROMIUM_EXECUTABLE` com o caminho de um Chrome/Chromium instalado. Os screenshots são gravados em `test-results/`, que é ignorado pelo Git.

Resultados da execução local:

- **10 testes analíticos:** organização simples/coletiva, individuais, medição mista, cobertura ausente, datas distintas, snapshot histórico, energia/múltiplas instalações, não duplicação de consumo/custo, comparação mensal, legado e validações.
- **13 cenários de banco**, dentro de um teste integrador: script de conferência, preservação de campos anteriores, fatura atômica, unicidade/edição, rollback por metadados inválidos, duplicação de uma conta em pontos distintos, períodos sobrepostos, integridade dos vínculos, substituição de medidor, isolamento A/B, viewer/anônimo, fila de PDFs e escrita pelo cliente anterior.
- **9 cenários de UI**, dentro de um teste integrador: organização/local, ponto individual, instalação/retirada/substituição de medidor, leitura/fatura/PDF com próximo mês, download/troca de PDF, falha de rede, filtros/dashboard/responsividade, fallback pré-migração e redirecionamento de sessão ausente.
- **Screenshots inspecionados:** dashboard desktop e formulário mobile. Foram capturados também dashboard tablet/mobile e formulário desktop. Não foi identificado overflow horizontal da página em 1440, 768 e 390 px; tabelas têm rolagem interna e formulários têm rolagem vertical.

O PostgreSQL local usa um schema `auth` e um schema `storage` mínimos de teste. As políticas e a migração são executadas de verdade com troca de papel (`authenticated` / `anon`) e IDs de usuário. O teste não substitui um teste de Storage HTTP/Supabase com JWT real, nem reproduz múltiplas conexões concorrentes. O teste de UI simula a API; ele exercita o navegador e a aplicação, sem gravar no projeto real.

## Pendências reais e próximas evoluções

- Aplicar a migração no projeto Supabase, executar a verificação e validar com duas sessões reais. Não foi aplicada nesta entrega.
- Confirmar o deploy automático no Netlify; o envio ao GitHub não equivale a uma confirmação do status do deploy.
- Validar limites/políticas do Storage já instalados no ambiente real e entrega de PDFs com usuários autorizados. A migração nova mantém o bucket e as políticas anteriores.
- Testar concorrência em um PostgreSQL com conexões independentes. As validações serializam operações por ponto/organização, mas não foi executado um teste de carga/conflito distribuído.
- Evoluções futuras: worker de limpeza sem depender de abertura do painel, consultas agregadas no servidor, leituras acumuladas/diárias, múltiplas faturas/retificações, OCR, integrações com concessionárias, convites e rateio financeiro com regras explícitas.

As instruções operacionais e a estratégia de recuperação estão em `ATUALIZACAO_V2.md`.
