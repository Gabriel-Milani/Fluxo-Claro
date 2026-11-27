# FluxoClaro — SaaS MVP

## Atualização do modelo de consumo (v2)

O painel agora distingue locais, pontos de consumo, medidores, leituras e faturas, com análises sem dupla contagem entre geral e subpontos. Para um banco já existente, siga [o guia de atualização v2](docs/ATUALIZACAO_V2.md): ele contém a nova migração incremental e as verificações necessárias. **Não execute novamente o schema inicial abaixo para atualizar.**

Enquanto a migração v2 não for aplicada, o carregador mantém o painel anterior. O [relatório técnico e de testes](docs/RELATORIO_V2.md) descreve a implementação e os limites. Para uma instalação nova, o schema inicial e a migração de PDFs (reproduzida em `tests/fixtures/pdf-v1.sql`) são pré-requisitos antes da migração v2.

Site multipáginas + área privada real para administrar o consumo mensal de água e energia.

**Tecnologias:** HTML, CSS, JavaScript (sem compilação), Supabase Auth + PostgreSQL + RLS, hospedagem estática no Netlify.

## O que já existe no código

| Área | Situação |
|---|---|
| Landing page original com 8 páginas | Preservada |
| Criação de conta, entrada, saída | Implementado via Supabase Auth |
| Confirmação de e-mail | Gerenciada pelo Supabase quando habilitada |
| Solicitação e troca de senha | Implementado; depende de e-mail configurado |
| Organização própria por cliente | Implementado |
| Alternar entre múltiplas organizações | Implementado |
| Isolamento por organização | Políticas RLS no PostgreSQL |
| Cadastrar, editar e excluir unidades | Implementado |
| Cadastrar, editar e excluir consumo mensal | Implementado |
| Consumo de água (m³) e energia (kWh) | Implementado |
| Informar custo da conta (opcional) | Implementado |
| Dashboard com totais por período e variação | Calculado com dados reais |
| Alertas de variação ±20% | Calculados com dados reais dos meses adjacentes |
| Exportação de lançamentos CSV | Implementado |
| Cobrança de assinatura e liberação por plano | **Não implementado** |
| Leitura automática da concessionária/sensores | **Não implementado** |
| Cadastro de colaboradores/convites | **Não implementado** |

A aplicação **não usa números fictícios** na área do cliente. Antes do primeiro cadastro, o dashboard exibe estados vazios.

## Publicar grátis — configuração inicial (sem backend próprio)

1. Crie um projeto gratuito em https://supabase.com/dashboard . Guarde a senha do banco em local seguro.
2. Abra o projeto em **SQL Editor → New query**. Copie e execute integralmente o arquivo `supabase/schema.sql` (em projeto novo). Espere a execução sem erros.
3. No Supabase, abra **Project Settings → API** (ou **Connect / API Keys**, conforme a interface). Copie **Project URL** (`https://...supabase.co`) e a **publishable key** (ou legacy `anon` key). **NÃO copie `service_role`, secret key ou senha do banco para nenhum arquivo do site.**
4. Abra `supabase-config.js` no editor e substitua as duas strings `COLE_...` por URL e chave pública. Exemplo:
   ```js
   export const SUPABASE_URL = 'https://SEU-PROJETO.supabase.co';
   export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_...';
   ```
5. Configure a autenticação no Supabase em **Authentication → URL Configuration**:
   - **Site URL**: `https://SEU-SITE.netlify.app` (o endereço que o Netlify lhe der).
   - **Redirect URLs**: `https://SEU-SITE.netlify.app/**` (ou URLs explícitas para `app.html`, `redefinir-senha.html`).
   - Para testar localmente, adicione `http://localhost:8000/**`.
6. **Authentication → Providers → Email**: para teste individual, é possível usar login por e-mail/senha. Com confirmação habilitada, o usuário recebe um link; para usuários reais, configure um **SMTP externo** em **Authentication → SMTP Settings** e teste entrega. O SMTP padrão do Supabase não é apropriado para enviar convites a clientes externos. Para um piloto *local, temporário e controlado*, desabilitar confirmação de e-mail simplifica o cadastro, mas **não faça isso para operação pública sem controles de abuso**.
7. Extraia o ZIP. Em https://app.netlify.com/drop arraste **a pasta que contém `index.html`**, e não uma pasta acima dela. Se já existe um site no Netlify, use o envio de deploy manual no painel **Deploys** do mesmo projeto para atualizar sem trocar o endereço. A pasta é estática, não precisa de build.
8. Confira URLs: `/` (página inicial), `/cadastro.html`, `/entrar.html`, `/app.html`. Abra o cadastro, crie um usuário, confirme o e-mail se necessário, entre e crie sua organização.
9. Cadastre uma unidade e faça lançamentos de meses consecutivos para que as comparações e os alertas apareçam. A confirmação das URLs de retorno deve estar correta antes de testar links de e-mail.

**Sequência sugerida:** crie o Supabase + execute o SQL, configure a chave pública, publique no Netlify, configure URLs de retorno e depois faça o primeiro cadastro.

## Como testar no computador

Por usar módulos JavaScript, **não abra `app.html` com `file://`**. Execute um servidor local dentro da pasta:

```bash
python -m http.server 8000
```

Depois acesse `http://localhost:8000/`. O banco só é acessado quando você adiciona as duas chaves públicas em `supabase-config.js`.

## Estrutura de arquivos

- `index.html`, `solucao.html`, `como-funciona.html`, `segmentos.html`, `demonstracao.html`, `planos.html`, `contato.html`, `canvas.html` — site público.
- `entrar.html`, `cadastro.html`, `recuperar-senha.html`, `redefinir-senha.html` — conta.
- `app.html`, `app.css`, `app.js` — painel privado.
- `auth.css`, `auth.js`, `recovery.js` — interfaces e lógica de acesso.
- `supabase-config.js`, `supabase-client.js` — integração com Supabase.
- `supabase/schema.sql` — banco e isolamento de dados (RLS).
- `styles.css`, `script.js` — site institucional.

## Segurança e funcionamento

- A proteção de dados acontece no banco: políticas **RLS** exigem `auth.uid()` vinculado à organização. Apenas esconder páginas não seria suficiente.
- A chave `publishable`/`anon` pode ser pública **somente com RLS configurado corretamente**. Jamais coloque credenciais administrativas no navegador.
- No MVP, cada usuário cria e administra suas organizações; papéis `admin`/`viewer` estão previstos no banco para expansão, mas ainda não há convites ou colaboradores.
- Uma unidade pode ter **um lançamento mensal por recurso**. A quantidade informada é **consumo do mês**, não o valor acumulado de um medidor.
- Comparações percentuais só são mostradas quando existem dados dos **mesmos locais nos dois meses**. Alertas com ±20% exigem dois registros consecutivos da mesma unidade e do mesmo recurso.
- Excluir uma unidade também exclui seus lançamentos (a interface pede confirmação).
- O painel carrega até **5.000 lançamentos por organização** nesta versão. Para volumes maiores, implementar consultas agregadas e paginação no servidor.
- Para clientes pagantes, antes do lançamento comercial é necessário revisar LGPD, retenção/backups, monitoramento, cobrança, envio de e-mails, limites por plano, testes de segurança e gestão de usuários.
- **Não há integração real com concessionárias** ou sensores. Dados são inseridos manualmente, e a redução de consumo **não é garantida**.

## Teste de isolamento entre clientes

1. Em um navegador, entre como Usuário A, crie a organização Alfa, uma unidade e um lançamento.
2. Em outro perfil anônimo ou navegador diferente, registre Usuário B, crie a organização Beta.
3. O Usuário B não deve ver a organização Alfa nem seus dados.
4. Se B modificar uma requisição no navegador tentando consultar ou alterar `organization_id` da Alfa, o PostgreSQL deve negar ou retornar zero resultados devido à RLS e à FK composta.

## Limitações de implantação

A estrutura de código e o SQL estão prontos, mas **não é possível ativar banco, enviar e-mails ou publicar em uma conta sua sem você criar/conectar o projeto Supabase e o site Netlify**. Os arquivos entregues contêm placeholders públicos, não credenciais reais.
