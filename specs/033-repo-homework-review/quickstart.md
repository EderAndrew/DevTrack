# Quickstart: 033

1. `apps/api/.env`: `REPO_DELIVERY_ENABLED=true`, `GITHUB_TOKEN=<fine-grained, public repos read-only>`.
   `pnpm --filter api prisma migrate deploy`, `pnpm dev`.
2. As a teacher: Banco de trabalhos → Novo → "Trabalho para casa (repositório GitHub)"; statement + 3 criteria (20/50/30);
   approve; apply to a class subject from now to +10 min.
3. As a student of the turma: Minhas atividades → the homework → paste `https://github.com/<you>/<public-repo>` →
   "Entregar": the confirmation shows branch and commit; push a commit and "Atualizar entrega": the commit changes.
   Try a private or nonexistent repo: "Repositório não encontrado ou não público…".
4. After the end: the teacher opens Entregas → the delivery → "Abrir no GitHub" opens the tree at the commit; grade by
   criterion; release; the student sees grade, criteria points and feedback.
5. AI: as ADMIN, Operação de IA → enable `repo-reviewer` (only after `pnpm --filter api eval:repo-review` approves a
   model). As the teacher, "Analisar" → "Na fila" → "Concluída" with the suggestion; "Usar sugestão" pre-fills the form.
6. Tests: `pnpm --filter api test -t "033/"`, `pnpm --filter web test -t "033/"`, `pnpm --filter api test:security`.
