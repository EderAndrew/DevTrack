# Web UI: 033

Design System components and tokens only; Portuguese copy below is normative where quoted.

## Bank (`features/works`)

- New work: "Tipo de trabalho" radio — "Com questões" (default) / "Trabalho para casa (repositório GitHub)". Fixed after
  saving (field read-only on edit).
- Homework editor: "Enunciado" (textarea, Markdown rendered as text in the preview like other statements), "Rubrica"
  list: per criterion "Nome do critério", "O que se espera" (optional), "Pontos"; add / remove / move up / down; 1–10;
  "Nota máxima: N" (sum, computed). Errors tied to the field.
- Bank list: badge "Trabalho para casa"; filter by type.

## Apply (`features/activities`)

- Choosing a homework work: the form shows only title, instructions and "Período" (032); no attendance, options, group,
  code execution. If delivery is unavailable: the "Aplicar" button disabled with "A entrega por repositório está
  desativada no momento." (and the API `409` handled the same).
- Activity list/detail: type label "Trabalho para casa"; "Entregas: X de Y".

## Deliveries and review (`features/activities`)

- "Entregas" table: aluno, situação ("Entregue" / "Não entregue"), data do commit, data da entrega, análise ("—",
  "Na fila", "Em andamento", "Concluída", "Repositório indisponível", "Falhou"), "Abrir". Button "Analisar todas"
  (disabled with the reason from the availability route: "Disponível após o fim do período", "Resultado já liberado",
  "Análise desativada"). Polls the requests every 5 s only while any is "Na fila"/"Em andamento".
- Delivery page:
  - Card "Repositório entregue": repository, branch, commit (7 chars, monospaced), "Commit de {data}", "Entregue em
    {data}", link "Abrir no GitHub" (`browseUrl`, `target="_blank" rel="noopener noreferrer"`); "Entregas anteriores"
    collapsible.
  - "Correção por critério": per criterion name, description, points input (0–max) and feedback; "Feedback geral";
    "Nota: soma". Before the end: read-only with "A correção fica disponível após o fim do período.".
  - Panel "Análise do repositório" (marked "Sugestão — revise antes de usar"): status; when done: "Nota sugerida",
    per criterion suggested points / max, justification, evidence links (`url`), "Sem sugestão" where null; "Visão
    geral"; "Estrutura de pastas"; "Pontos de atenção" (kind label: "Requisito ausente", "Problema", "Texto dirigido
    ao avaliador", "Análise parcial", "Outro"); "Rascunho de feedback"; "Arquivos não lidos" (collapsible, with
    reasons). Button "Usar sugestão" fills points and feedback (unsaved, with the notice "Revise e salve a correção.").
    Button "Analisar novamente (restam N)". "Histórico de análises" (previous results, read-only).
  - "Histórico do repositório" (facts, neutral): "N commits", "Primeiro commit em …", "Último commit em …", "N commits
    no branch depois do fim do período" (only if > 0), "Entregue em um único commit" (only if true), "O commit entregue
    não é mais o último do branch" (only if `deliveredIsHead` is false). No other wording.
  - "Repositório indisponível": "Não foi possível acessar o repositório no commit entregue. Corrija pelo link, se ainda
    estiver acessível, ou manualmente."

## Student (`features/student-activities`)

- Homework page: title, "Período", instructions, statement. Delivery form: "Endereço do repositório no GitHub"
  (placeholder `https://github.com/usuario/repositorio`), button "Entregar" / "Atualizar entrega"; notice under the
  form: "Seu repositório será submetido a análise." Errors: "Informe o endereço de um repositório do GitHub, como
  https://github.com/usuario/repositorio.", "Repositório não encontrado ou não público. Confira o endereço e a
  visibilidade.", "O repositório está vazio. Envie seus arquivos e tente de novo.", "Não foi possível verificar o
  repositório agora. Tente novamente em instantes." (input kept).
- Confirmation: "Entregue" + repository, branch, commit (7), "Commit de {data}", "Entregue em {data}"; "Você pode
  atualizar a entrega até {fim do período}.".
- Status chip "Em análise" after delivering until the release (lists, Painel and Histórico use the same label for
  HOMEWORK). After the release: "Nota", per criterion name and points, feedback per criterion and general.
- Never any rubric, criterion, analysis or AI wording before the release.

## Accessibility

Labels, `aria-describedby` for hints and errors, status changes from polling announced with `role="status"`, both
themes, 48 px targets (web guidance backlog), vitest-axe on each new component.
