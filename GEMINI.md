# Método de execução NovaesWeb

Em tarefas de código, correção ou atualização deste projeto, leia e aplique `.agent/skills/novaesweb-executor/SKILL.md` e `AGENTS.md` antes de alterar arquivos.

**Regra inviolável de atualizações**: toda atualização deve ser estritamente aditiva — nunca apague, resete ou sobrescreva entregas, pedidos, faturamento/extrato, vínculos ou estado persistido no Supabase (`driver_logistics_state` e `novaesweb_store/orders.json`). Nunca chame `persistLogisticsState()` antes de `loadLogisticsState()`.

Execute o escopo autorizado, valide o fluxo afetado e entregue relatório curto. Em pedidos somente de plano/análise, não implemente. Esta regra complementa as instruções existentes e não altera permissões de publicação ou acesso.
