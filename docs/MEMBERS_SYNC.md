# Sync de membros Booking → Flow

## Provisionamento (`provision-account`)

`POST /functions/v1/provision-account` (verify_jwt=false; JWT assinado com
`EMBED_SHARED_SECRET`).

```json
{ "company_id": "<id da empresa no Booking>", "access_host": "flow-<slug>.zailom.com",
  "email": null, "owner": null,
  "workspace": { "nome": "Empresa", "slug": "<slug>", "logo": "<url>",
                 "timezone": "America/Sao_Paulo", "locale": "pt-BR" },
  "members": [], "rotate_api_key": true,
  "company_name": "...", "company_cnpj": "...", "company_email": "...",
  "company_phone": "...", "company_address": "...", "company_sector": "...",
  "company_website": "...", "company_logo_url": "..." }
```

- Sem `email`/`owner` e sem membro `owner` ativo: cria/reaproveita o workspace
  **aguardando proprietário** (`owner_id: null`, `owner_status:
  "awaiting_owner"`, nenhum membro humano inventado) e devolve a chave
  `zf_live_...` (escopos incluem `members:sync` e `workspace:read`).
- Com `owner` e/ou `members[]`: sincroniza como abaixo. Lista enviada (mesmo
  vazia) ou `email`/`owner` explicitamente `null` = sync completo: ausente,
  `inactive` ou `pending_access` fica sem acesso.
- `rotate_api_key: true` no reprovisionar: emite chave nova e revoga a
  automática anterior (chaves manuais não são tocadas). Ausente = legado
  (rotaciona). `false` com chave ativa mantém a atual e devolve
  `api_key: null` (plaintext não é recuperável).
- `workspace{nome,slug,logo,timezone,locale}` e `company_*` são gravados
  (nome/timezone/locale no workspace; `company_*`/logo/timezone/locale no
  vínculo Booking). Sem `access_host`, o host é `flow-<workspace.slug>.zailom.com`.
- Chamadas antigas com `email` (standalone/legado) continuam: o e-mail vira
  `owner`, sem revogar membros não listados.

Resposta: `{ success, workspace_id, api_key, api_key_scopes, api_key_rotated,
owner_id, owner_status, awaiting_owner, workspace, access_host, members[],
active, pending_access, revoked, flow_api_base_url, ... }`.

## Sync contínuo (`flow-api`)

`POST /functions/v1/flow-api/v1/workspace/members/sync`
Auth: chave do workspace (`Authorization: Bearer zf_live_...` ou `x-flow-api-key`),
escopo `members:sync` (chaves antigas com `workspace:read` também são aceitas).
A chave determina o workspace; `company_id` precisa ser o do vínculo Booking.

```json
{ "company_id": "<id da empresa no Booking>",
  "members": [
    { "employee_id": "<id do colaborador>", "email": "a@b.com",
      "display_name": "Nome", "role": "owner|admin|editor|viewer", "status": "active" },
    { "employee_id": "<id>", "email": "c@d.com", "role": "editor", "status": "pending_access" },
    { "employee_id": "<id>", "role": "editor", "status": "inactive" }
  ] }
```

Idempotente por `company_id + employee_id`: cria/reaproveita usuário pelo e-mail,
atualiza papel; ausente da lista ou `inactive`/`desligado` revoga membro e
credencial contextual; `pending_access` fica registrado revogado (sem acesso)
até vir `active`. Sem `owner` ativo restante, `owner_id` volta a `null`
(aguardando proprietário). Resposta: `{ success, workspace_id, company_id,
active, pending_access, revoked, owner_status, members[] }`.

Aplicação (nesta ordem): migrations `20261226190000_settings_members_sync.sql`
e `20261226210000_provision_without_owner.sql`; redeploy `flow-api` e
`provision-account` (verify_jwt=false) conferindo a versão viva antes;
deploy `delete-account` (verify_jwt=true).
