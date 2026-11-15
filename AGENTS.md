# Diretrizes de Projeto — NovaesWeb Loja Modelo & API Logística

## Protocolo Inviolável de Preservação de Dados em Atualizações (Multi-IA)

Regra absoluta para qualquer IA, automação ou desenvolvedor que editar este repositório:

1. **Toda atualização é estritamente aditiva**: adicione funcionalidades sem apagar, zerar, sobrescrever ou recriar entregas (`assignments`), pedidos (`orders.json` / `orderProjectionsByStore`), histórico, faturamento/extrato (`payouts`, fees), contas ou vínculos (`driver_accounts`, `delivery_store_memberships`, `drivers`), configurações de loja (`settingsByStore`) ou estado em `driver_logistics_state`.
2. **Nunca persista antes de carregar (`databaseRevision >= 0`)**: em serverless (`src/app/api/v1/logistics/[action]/route.ts`), nunca chame `persistLogisticsState()` sem antes garantir `await loadLogisticsState()` bem-sucedido na execução atual.
3. **Nunca execute scripts destrutivos em produção**: não rode limpeza, reset, truncamento, seed destrutivo ou remoção de arquivos do bucket `novaesweb_store` ou tabela `driver_logistics_state`.
4. **Fluxo Retirada -> Minha Rota -> Iniciar Rota -> Mapa do Cliente**:
   - `pickup-confirm` coloca os pedidos em `picked_up` na aba `Minha Rota` do entregador e mantém o mapa ao vivo do cliente travado (`stage: 'locked'`).
   - Somente quando o entregador aciona `route-start` ("Iniciar rota"), os pedidos passam a `in_transit` com `routeStartedAt` e o mapa ao vivo do cliente é liberado (`stage: 'active'`).
5. **Regras complementares**: siga também `GEMINI.md` e `.agent/skills/novaesweb-executor/SKILL.md`.
