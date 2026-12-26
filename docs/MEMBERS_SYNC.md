# Sync de membros Booking → Flow

`POST /functions/v1/flow-api/v1/workspace/members/sync`
Auth: chave do workspace (`Authorization: Bearer zf_live_...` ou `x-flow-api-key`),
escopo `members:sync` (chaves antigas com `workspace:read` também são aceitas).
A chave determina o workspace; `company_id` precisa ser o do vínculo Booking.

```json
{ "company_id": "<id da empresa no Booking>",
  "members": [
    { "employee_id": "<id do colaborador>", "email": "a@b.com",
      "display_name": "Nome", "role": "owner|admin|editor|viewer", "status": "active" },
    { "employee_id": "<id>", "email": "c@d.com", "role": "editor", "status": "inactive" }
  ] }
```

Idempotente por `company_id + employee_id`: cria/reaproveita usuário pelo e-mail,
atualiza papel; ausente da lista ou `inactive`/`desligado` revoga membro e
credencial contextual. Resposta: `{ success, workspace_id, company_id, active, revoked, members[] }`.

Aplicação (nesta ordem): migration `20261226190000_settings_members_sync.sql`;
redeploy `flow-api` e `provision-account` (verify_jwt=false) conferindo a versão
viva antes; deploy `delete-account` (verify_jwt=true).

## Duas origens (20261226220000)
`workspace_members.source`: `booking` (sincronizado, somente leitura no Flow),
`flow` (local, convidado/editado/removido só no Flow) e `both` (as duas).
Sync do Booking nunca apaga membro local: ausente/inativo com `both` perde só
a origem Booking e continua local com `local_role`. Nome do workspace =
nome da empresa do Booking (`workspace.name` no sync / `company_name` no
provisionamento), nunca e-mail; migration corrige o existente.
