import type { TeacherHomework } from "@repo/contracts";
import { formatGrade } from "../schemas/activity-form";

/** 033: the tab of a homework's statement and rubric, in place of "Questões e gabarito". */
export const HOMEWORK_TAB = "Enunciado e rubrica";

/**
 * 033 (contracts/web-ui.md): the homework as applied — its statement and its rubric criteria with their points,
 * copied at application (later bank edits never reach it). Texts render as text, never HTML.
 */
export function HomeworkContent({ homework, totalGrade }: { homework: TeacherHomework; totalGrade: string | null }) {
  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="trabalho-casa-enunciado" className="flex flex-col gap-2">
        <h3 id="trabalho-casa-enunciado" className="m-0 text-h3">
          Enunciado
        </h3>
        <p className="m-0 whitespace-pre-wrap">{homework.statement}</p>
      </section>
      <section aria-labelledby="trabalho-casa-rubrica" className="flex flex-col gap-2">
        <h3 id="trabalho-casa-rubrica" className="m-0 text-h3">
          Rubrica
        </h3>
        <ol className="m-0 flex flex-col gap-3 pl-6">
          {homework.criteria.map((criterion) => (
            <li key={criterion.id}>
              <p className="m-0 font-semibold">
                {criterion.name} — {formatGrade(criterion.value)} {criterion.value === "1.00" ? "ponto" : "pontos"}
              </p>
              {criterion.description ? <p className="m-0 whitespace-pre-wrap text-text-secondary">{criterion.description}</p> : null}
            </li>
          ))}
        </ol>
        {totalGrade ? <p className="m-0">Nota máxima: {formatGrade(totalGrade)}</p> : null}
      </section>
    </div>
  );
}
