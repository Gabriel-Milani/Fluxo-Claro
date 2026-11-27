# Atualização estrutural do FluxoClaro — 27/11/2026

## O que você precisa fazer no Supabase

O código foi preparado para funcionar no banco existente. Esta atualização exige **uma nova migração**, diferente da migração dos PDFs que você já executou.

1. Antes de executar, faça backup/exportação das tabelas `organizations`, `organization_members`, `locations` e `readings`, incluindo os metadados dos anexos. Preserve também os documentos do bucket `fluxoclaro-faturas`. Um backup só do PostgreSQL não é uma cópia dos arquivos do Storage. Se houver um ambiente de teste, aplique nele primeiro.
2. Entre no projeto **zmpyrciufswopbomivhf**, abra **SQL Editor → New query**: https://supabase.com/dashboard/project/zmpyrciufswopbomivhf/sql/new .
3. Abra no GitHub o arquivo `FluxoClaro/supabase/2026-11-27_modelo_consumo_v2.sql`. Copie o conteúdo inteiro, incluindo `begin` e `commit`, e execute **uma única vez**. Não execute `schema.sql` novamente. A migração de PDFs anterior deve estar instalada.
4. Se houver erro, não execute trechos isolados nem tente recriar tabelas. Salve a mensagem e corrija a incompatibilidade antes de repetir. O script é transacional e verifica a preservação dos campos anteriores, inclusive IDs, consumo, custo, autoria, timestamps e caminhos dos PDFs, antes de confirmar a atualização.
5. Em outra query, execute `FluxoClaro/supabase/verificar_modelo_v2.sql`. As contagens de problemas devem ser **zero**; todas as tabelas listadas devem ter RLS habilitada; o bucket deve continuar com `public=false` e limite de 10 MB.
6. Confira o deploy da branch `main` no Netlify e abra `/app.html` com **Ctrl+F5**. Se a migração ainda não tiver sido aplicada, o site abre automaticamente o painel anterior. Se ela já tiver sido aplicada e o cache da API ainda não tiver atualizado, aguarde a recarga do schema e tente novamente; o script envia a notificação de recarga ao PostgREST.
7. Em **Configurações**, escolha o tipo de organização. Em condomínios, informe o modelo de medição de água. Nenhuma organização antiga foi classificada automaticamente: todas começam como “Outro / Não informada”.
8. Confira os lançamentos antigos e baixe um PDF já existente. Os pontos criados pela migração têm o sufixo “histórico”. Para novos acompanhamentos, cadastre locais, pontos e medidores conforme a estrutura real. Não cadastre o mesmo consumo em um ponto de histórico e em um novo ponto para o mesmo período.

Você não precisa trocar as chaves públicas, criar outro bucket, instalar Edge Functions ou configurar OCR. Nenhuma chave administrativa deve ser colocada no frontend. Não conceda acesso anônimo às tabelas para tentar resolver um erro de autenticação.

## Como configurar os cenários

| Cenário | Cadastro e análise |
|---|---|
| Comércio, escritório ou escola com uma conta | Um local e um ponto independente do recurso, com fatura opcional. Medidor é opcional. |
| Condomínio coletivo | Um ponto “Geral / coletivo”. Registre o consumo e, se houver, a fatura/PDF. Não há consumo individual presumido. |
| Condomínio individualizado | Um geral e os pontos individuais, cada um vinculado ao geral. Podem estar em locais diferentes, como apartamentos e blocos. |
| Condomínio misto | Cadastre apenas os pontos dos quais possui dados autorizados. Não confirme cobertura completa se faltarem unidades esperadas. A soma disponível é marcada como parcial e a diferença fica indisponível. |
| Áreas comuns | Um ponto “Área comum”. Se ele estiver incluído no geral, vincule ao geral. Se tiver uma conta independente, deixe sem vínculo. |
| Múltiplas instalações de energia | Pontos independentes quando não houver sobreposição. Se houver geral que inclui submedidores, vincule os subpontos ao geral. |
| Medição compartilhada | Escolha a modalidade correspondente e registre somente o consumo efetivamente conhecido. O aplicativo não divide uma conta entre unidades. |

Para calcular geral menos individuais, informe as mesmas datas inicial/final nos lançamentos e confirme, no lançamento geral daquele mês, que todos os pontos individuais esperados foram cadastrados. O banco registra os IDs esperados naquele período. A diferença exige todos esses lançamentos e datas exatamente iguais. O valor calculado **não recebe rótulo de vazamento ou áreas comuns** e não gera rateio.

Para substituir um medidor, use **Retirar**, informe o último dia de uso e cadastre o novo com instalação a partir do dia seguinte. Os registros antigos continuam vinculados ao medidor anterior e ao mesmo ponto. O MVP usa consumo do período, não calcula consumo a partir do mostrador acumulado.

## Verificação segura após instalar

Faça os testes em uma organização de teste, com PDFs sem dados pessoais:

1. Salve um consumo de 300 m³ no geral e 120 + 140 m³ em dois pontos individuais, com o mesmo intervalo e cobertura completa. O total de água deve ser 300, a soma individual 260 e a diferença 40.
2. Remova a confirmação de cobertura ou use datas distintas em um dos individuais. A diferença deve ficar indisponível. Não basta selecionar “Individualizada” na organização para habilitar o cálculo.
3. Anexe, baixe, substitua e remova um PDF. Após uma substituição, confira o nome correto e se o arquivo anterior foi removido ou ficou na fila de limpeza.
4. Em outro perfil do navegador, use um usuário que pertença somente a outra organização. Os registros, faturas e objetos do Storage da primeira não podem ser consultados. Tentar uma gravação com IDs da primeira deve falhar. Esse teste precisa de sessões autenticadas distintas; o SQL Editor como administrador não comprova RLS.
5. Confira que um usuário `viewer` só consulta e baixa documentos; `admin` gerencia locais/pontos/medidores/leituras; apenas `owner` altera a configuração da organização.
6. Edite um lançamento, tente duplicá-lo no mesmo ponto/mês e teste “Salvar e cadastrar próximo mês”. O lançamento existente deve abrir em edição em vez de ser duplicado.

## GitHub e Netlify

Os arquivos permanecem em `FluxoClaro/` no repositório. O site continua estático, com módulos JavaScript e sem build obrigatório. Mantenha o diretório de publicação e a configuração atuais do Netlify. O `package.json` existe para testes de desenvolvimento; nenhuma biblioteca de testes é carregada pelo navegador.

O carregador `app.js` identifica a existência das colunas novas e importa `app-v2.js` ou `app-legacy.js`. O fallback é destinado à janela entre deploy e migração. Depois de cadastrar estruturas novas, não use uma versão antiga do painel para analisar somas: ela não conhece a relação entre geral e subpontos.

Se a migração falhar, a transação não deve deixar transformações parciais. Depois de uma migração concluída e do uso do modelo novo, prefira correções incrementais. Não há script de rollback destrutivo: voltar ao banco anterior exigiria restauração de backup e poderia perder dados cadastrados depois dele. Preserve as tabelas e o histórico ao corrigir problemas.

## Limites do MVP

- Um lançamento por ponto e mês de referência. Datas podem representar o período real de faturamento, sem obrigar coincidência com o mês-calendário. Períodos sobrepostos no mesmo ponto são bloqueados.
- Não há leituras diárias acumuladas, OCR, integração de concessionárias, rateio financeiro, convites ou cobrança nesta entrega.
- Uma leitura pode ter uma fatura, com um PDF. Faturas retificadoras múltiplas e faturas que englobem vários pontos exigem evolução do modelo; não registre uma mesma conta repetidamente em pontos independentes.
- Quando concessionária e instalação são informadas, o banco bloqueia duplicação dessa conta no mesmo mês ou em intervalos sobrepostos, mesmo em pontos diferentes. Sem esses identificadores não há como provar automaticamente que PDFs ou contas distintas representam a mesma fatura.
- Estrutura de um ponto com histórico, subpontos ou cobertura histórica confirmada não pode ser transferida. Arquive e crie um novo ponto para mudanças estruturais. É possível editar o nome, a modalidade e os dados padrão da concessionária.
- Locais e pontos são arquivados em vez de apagados. Arquivamento não apaga lançamentos nem os retira do histórico do período.
- Custos do dashboard são somados pela referência da fatura nos pontos gerais/independentes. Custos de subpontos incluídos no geral ficam visíveis na distribuição, sem repetição no total. Não são um saldo a pagar nem uma conciliação financeira.
- O consumo total fica indisponível quando as datas dos pontos que comporiam o total diferem. Histórico antigo sem datas pode ser comparado por referência mensal, com indicação de origem histórica; não permite conciliação geral/individual sem informar datas e cobertura.
- A análise carrega registros com paginação de 1.000 por requisição e interrompe em vez de exibir totais truncados ao atingir 50.000 registros por entidade. Uma versão maior deve agregar/paginar no servidor.
- Banco e Storage não participam da mesma transação. Antes do upload, o app reserva o caminho em uma fila durável. Substituições/exclusões entram na mesma fila por trigger. A limpeza verifica vínculos e tenta novamente no próximo carregamento/troca de organização para itens com mais de uma hora. Arquivos vinculados não são removidos pela limpeza. Sem alguém abrir o painel, a fila pode permanecer pendente; um worker periódico é uma evolução futura.
- Uma perda de rede após a gravação pode deixar a interface sem confirmação. Recarregue e verifique o histórico antes de repetir; a unicidade do banco impede duplicação no mesmo ponto/mês. Reservas de PDFs de uma gravação incerta são mantidas para limpeza posterior.

## Referências técnicas

As funções chamadas pelo frontend usam `security invoker`, preservando as permissões/RLS da sessão: [Supabase — funções de banco](https://supabase.com/docs/guides/database/functions). Os triggers internos que sincronizam faturas e verificam duplicidades têm `search_path` fixo, execução direta revogada e só são disparados pelas operações autorizadas. O isolamento se apoia nas políticas e chaves estrangeiras compostas, conforme [Supabase — RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) e [PostgreSQL — constraints](https://www.postgresql.org/docs/current/ddl-constraints.html).
