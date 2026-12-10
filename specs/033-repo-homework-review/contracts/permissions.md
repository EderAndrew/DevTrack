# Permissions: 033

| Operation | Permission | Roles | Resource context (else `404`) |
|-----------|------------|-------|-------------------------------|
| Create/edit/archive a homework in the bank | `trabalhos.criar` / `trabalhos.editar` / `trabalhos.arquivar` / `trabalhos.aprovar` | TEACHER | own work |
| Apply a HOMEWORK | `atividades.aplicar` | TEACHER | teacher of the class subject (027) |
| Deliver / redeliver | `atividades.proprias.responder` | STUDENT | ACTIVE enrollment in the class's turma; activity published, ACTIVE |
| Read own homework, delivery | `atividades.proprias.visualizar` | STUDENT | same |
| Read own result (after release) | `notas.proprias.visualizar` | STUDENT | same |
| See deliveries | `entregas.visualizar` | TEACHER | teacher of the class subject |
| Grade by criterion | `notas.lancar` | TEACHER | same |
| Release | `notas.liberar` | TEACHER | same |
| Request / read analyses, availability | **`ia.entregas.analisar` (new)** | TEACHER | same |
| Tool `read-repo-review-request` | `ia.entregas.analisar` | (execution's teacher) | the request is the workspace's and this execution's |
| Enable/disable the agent | `ia.agentes.gerenciar` | ADMIN | — |
| See cost and executions | `ia.operacao.visualizar` | ADMIN | — |

MANAGER and STUDENT never reach the analysis routes (`403` for the missing permission). Another teacher's class
subject in the same turma → `404`.
