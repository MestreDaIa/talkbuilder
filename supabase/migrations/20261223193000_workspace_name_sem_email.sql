-- Workspace provisionado nascia como "<email> Workspace" e o e-mail aparecia
-- na tela Entrar. Renomeia os existentes para um nome público derivado do
-- slug; provision-account/resolve-flow-tenant/LoginPage também sanitizam.
UPDATE public.workspaces
SET name = initcap(replace(regexp_replace(slug, '^flow-', ''), '-', ' '))
WHERE name ~* '[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}';
