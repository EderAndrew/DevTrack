"use client";

import {
  HOMEWORK_STATEMENT_MAX,
  WORK_CRITERION_NAME_MAX,
  WORK_CRITERION_RUBRIC_MAX,
  WORK_QUESTIONS_MAX,
  WORK_QUESTIONS_MIN,
} from "@repo/contracts";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { useFieldArray, type UseFormReturn, useWatch } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { FieldMessage } from "@/components/ui/field-message";
import {
  criteriaTotal,
  emptyCriterion,
  formatGrade,
  type WorkFormValues,
} from "../schemas/work-form";
import { InputField, TextareaField } from "./form-fields";
import {
  ADD_CRITERION_ID,
  CRITERIA_TOTAL_ID,
  criterionActionId,
  criterionFieldId,
  HOMEWORK_STATEMENT_ID,
} from "./work-form-ids";

/**
 * 033 contracts/web-ui.md § Bank: the homework's "Enunciado" and its "Rubrica", 1–10 criteria, each with its name,
 * what is expected (optional) and its own points; "Nota máxima" is their sum, never typed. Moving a criterion keeps
 * the focus on the button that moved it and announces the result once, through the form's status region.
 */
export function HomeworkEditor({
  form,
  errorFor,
  announce,
}: {
  form: UseFormReturn<WorkFormValues>;
  errorFor: (fieldId: string) => string | undefined;
  announce: (message: string) => void;
}) {
  const { register, control } = form;
  const criteria = useFieldArray({ control, name: "criteria" });
  const values = useWatch({ control, name: "criteria" });
  const total = criteriaTotal(values);
  const pendingFocus = useRef<string | null>(null);

  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    pendingFocus.current = null;
    document.getElementById(id)?.focus();
  });

  const add = () => {
    criteria.append(emptyCriterion(), { shouldFocus: false });
    pendingFocus.current = criterionFieldId(criteria.fields.length, "name");
    announce(`Critério ${criteria.fields.length + 1} adicionado.`);
  };
  const remove = (index: number) => {
    criteria.remove(index);
    pendingFocus.current = ADD_CRITERION_ID;
    announce(`Critério ${index + 1} removido.`);
  };
  const move = (from: number, to: number) => {
    criteria.move(from, to);
    const direction = to < from ? "subir" : "descer";
    const edge =
      (direction === "subir" && to === 0) ||
      (direction === "descer" && to === criteria.fields.length - 1);
    pendingFocus.current = criterionActionId(
      to,
      edge ? (direction === "subir" ? "descer" : "subir") : direction,
    );
    announce(`Critério ${from + 1} movido para a posição ${to + 1}.`);
  };

  const totalError = errorFor(CRITERIA_TOTAL_ID);

  return (
    <>
      <TextareaField
        id={HOMEWORK_STATEMENT_ID}
        label="Enunciado"
        required
        rows={8}
        hint="O que o aluno deve construir e entregar no repositório. Até 20.000 caracteres."
        maxLength={HOMEWORK_STATEMENT_MAX}
        error={errorFor(HOMEWORK_STATEMENT_ID)}
        {...register("statement")}
      />

      <section aria-labelledby="rubrica-titulo" className="mb-6">
        <h2 id="rubrica-titulo" className="mt-0 mb-2 text-h3">
          Rubrica
        </h2>
        <p className="mt-0 mb-4 text-text-secondary">
          De {WORK_QUESTIONS_MIN} a {WORK_QUESTIONS_MAX} critérios. Cada um vale
          os pontos que você informar; a nota máxima é a soma.
        </p>
        {criteria.fields.map((field, index) => {
          const heading = `Critério ${index + 1}`;
          const headingId = `criterio-${index + 1}-titulo`;
          return (
            <Card
              key={field.id}
              role="group"
              aria-labelledby={headingId}
              className="mb-4"
            >
              <CardHeader className="flex flex-wrap items-center justify-between gap-2">
                <h3 id={headingId} className="m-0 text-h3">
                  {heading}
                </h3>
                <div className="flex flex-wrap gap-2">
                  <Button
                    id={criterionActionId(index, "subir")}
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={index === 0}
                    onClick={() => move(index, index - 1)}
                  >
                    <ArrowUp aria-hidden="true" />
                    Mover para cima <span className="sr-only">{heading}</span>
                  </Button>
                  <Button
                    id={criterionActionId(index, "descer")}
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={index === criteria.fields.length - 1}
                    onClick={() => move(index, index + 1)}
                  >
                    <ArrowDown aria-hidden="true" />
                    Mover para baixo <span className="sr-only">{heading}</span>
                  </Button>
                  {criteria.fields.length > WORK_QUESTIONS_MIN ? (
                    <Button
                      id={criterionActionId(index, "remover")}
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => remove(index)}
                    >
                      <Trash2 aria-hidden="true" />
                      Remover <span className="sr-only">{heading}</span>
                    </Button>
                  ) : null}
                </div>
              </CardHeader>
              <CardContent>
                <InputField
                  id={criterionFieldId(index, "name")}
                  label="Nome do critério"
                  required
                  maxLength={WORK_CRITERION_NAME_MAX}
                  error={errorFor(criterionFieldId(index, "name"))}
                  {...register(`criteria.${index}.name`)}
                />
                <TextareaField
                  id={criterionFieldId(index, "rubric")}
                  label="O que se espera"
                  hint="Opcional."
                  maxLength={WORK_CRITERION_RUBRIC_MAX}
                  error={errorFor(criterionFieldId(index, "rubric"))}
                  {...register(`criteria.${index}.rubric`)}
                />
                <InputField
                  id={criterionFieldId(index, "points")}
                  label="Pontos"
                  required
                  inputMode="decimal"
                  hint="Ex.: 2 ou 2,5."
                  error={errorFor(criterionFieldId(index, "points"))}
                  {...register(`criteria.${index}.points`)}
                />
              </CardContent>
            </Card>
          );
        })}
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <Button
            id={ADD_CRITERION_ID}
            type="button"
            variant="secondary"
            onClick={add}
            disabled={criteria.fields.length >= WORK_QUESTIONS_MAX}
          >
            <Plus aria-hidden="true" />
            Adicionar critério
          </Button>
          <span className="text-body-sm text-text-secondary">
            {criteria.fields.length} de {WORK_QUESTIONS_MAX}
          </span>
        </div>
        {/* tabIndex -1: the error summary's link to the total lands here. */}
        <p
          id={CRITERIA_TOTAL_ID}
          tabIndex={-1}
          className="m-0 text-label text-foreground"
          aria-describedby={totalError ? `${CRITERIA_TOTAL_ID}-erro` : undefined}
        >
          Nota máxima: {total === null ? "—" : formatGrade(total)}
        </p>
        {totalError ? (
          <FieldMessage id={`${CRITERIA_TOTAL_ID}-erro`} tone="error">
            {totalError}
          </FieldMessage>
        ) : null}
      </section>
    </>
  );
}
