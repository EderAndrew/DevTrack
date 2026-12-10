"use client";

import type { IntegritySummary, RosterEntry, TeacherActivity } from "@repo/contracts";
import { zodResolver } from "@hookform/resolvers/zod";
import { Ban, Lock, Send } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { ErrorSummary, Field, SubmitButton } from "@/components/shared";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AttendanceTab } from "@/features/attendance/components/attendance-tab";
import { ExamRoomPanel } from "@/features/exam-session/components/exam-room-panel";
import { EXAM_ROOM_TITLE, pendingDecisionsLabel } from "@/features/exam-session/schemas/exam-session";
import { attendanceSummary, OUT_OF_ROOM, PAUSES_COLUMN, PRESENCE_COLUMN } from "@/features/attendance/schemas/attendance";
import { useCodeRunnerAvailability } from "@/features/code-run/hooks/use-code-runner-availability";
import { useErrorSummary } from "@/lib/forms/use-error-summary";
import { formatLongDateTime, formatTime } from "@/lib/messages/dates";
import { apiErrorCode, messageForError } from "@/lib/messages/error-messages";
import { isActivityVersionConflict, useActivity, useActivityActions, useHelpAvailability, useIntegritySummary } from "../hooks/use-activities";
import { formatDuration, helpsUsedLabel } from "../schemas/attempt-records";
import { rosterLines } from "../schemas/group-facts";
import {
  acceptsLateLegacy,
  ACTIVITY_TYPE_LABELS,
  activityStarted,
  type ActivityEditValues,
  ActivityEditSchema,
  activityEditDefaults,
  activityFormMessages,
  endEditOf,
  formatGrade,
  formatPeriod,
  formatPoints,
  hasWorkOptions,
  HELP_CHECK_PENDING,
  helpUnavailableText,
  isoToLocal,
  LEGACY_LATE_BADGE,
  mayAllowCodeExecution,
  mayChooseGroup,
  ROSTER_STATUS_LABELS,
  toUpdateActivityRequest,
} from "../schemas/activity-form";
import { ActivityQuestions } from "./activity-questions";
import { HOMEWORK_TAB, HomeworkContent } from "./homework-content";
import { ACTIVITY_TABS, type ActivityTab, ATTENDANCE_AND_EXAM, ATTENDANCE_AND_STUDENTS, isActivityTab } from "./activity-tabs";
import { ActivitySituation } from "./class-activities";
import { TextareaField } from "./form-fields";
import { GroupLabel } from "./group-facts";
import { GroupFormatField, WorkOptionBadges, WorkOptionsFieldset } from "./work-options";

export const VERSION_CONFLICT_NOTICE = "Esta atividade mudou em outra aba. Mostramos a versão atual; revise antes de continuar.";

/** 032 contracts/ui.md: a published exam's end, only later. */
export const EXTEND_END = "Estender término";
/** 032 contracts/ui.md: a work's end, which changes freely while the work is active (FR-012). */
export const CHANGE_WORK_END = "Alterar término";
const EXTEND_END_HINT = "Só um horário depois do término atual: quem já começou ganha de volta o tempo cortado, até a duração.";

export const EDIT_FIELD_IDS = {
  title: "editar-titulo",
  instructions: "editar-instrucoes",
  publishAt: "editar-publicacao",
  deadline: "editar-termino",
  controlled: "editar-modo-controlado",
  aiHelp: "editar-ajuda-ia",
  codeExecution: "editar-executar-codigo",
  groupSize: "editar-max-integrantes",
} as const;

const FIELD_OF_CODE: Record<string, string> = {
  INVALID_SCHEDULE: EDIT_FIELD_IDS.deadline,
  EXAM_END_CANNOT_MOVE_EARLIER: EDIT_FIELD_IDS.deadline,
  ACTIVITY_PERIOD_ENDED: EDIT_FIELD_IDS.deadline,
  ALREADY_PUBLISHED: EDIT_FIELD_IDS.publishAt,
  ACTIVITY_ALREADY_STARTED: EDIT_FIELD_IDS.controlled,
  AI_HELP_UNAVAILABLE: EDIT_FIELD_IDS.aiHelp,
  CODE_EXECUTION_NOT_ELIGIBLE: EDIT_FIELD_IDS.codeExecution,
};

export interface ActivityDetailProps {
  classId: string;
  activityId: string;
  /** `atividades.aplicar`: edit, close and cancel (UX only; the API authorizes). */
  canApply: boolean;
  /** `notas.liberar`: "Liberar resultado". */
  canRelease?: boolean;
  /** `chamada.registrar`: the "Chamada" of a `PRESENT_ONLY` work (016) and an exam's monitor (018). */
  canTakeAttendance?: boolean;
  /** `provas.encerramentos.decidir`: the decisions on an exam ended by warnings (018/US5). */
  canDecideHolds?: boolean;
  /** The tab `?aba=` opens (default "informacoes"; an EXAM's "alunos", its "Chamada e prova", 018). */
  initialTab?: ActivityTab;
}

/**
 * One activity of the class (012 contracts/web-ui.md, `/turmas/[id]/atividades/[activityId]`): its
 * data and edit (título, instruções, prazo, regra de atraso; publicação only while scheduled; a
 * Trabalho's mode and AI help, shown as text badges and editable until a student starts, 015), the
 * questions with the answer key, the students' situations with a link to each attempt, "Encerrar
 * atividade", "Liberar resultado" (confirmation with the submissions still pending) and "Cancelar
 * atividade" (danger, explicit text and confirmation), and the "Chamada" of a `PRESENT_ONLY` work
 * (016). Another tab's change reloads it with a notice.
 *
 * The title, the situation, the notices and the actions stay above three tabs (amendment 2026-10-11):
 * "Informações" (the data and the edit), "Alunos" — "Chamada e alunos" when the work takes attendance —
 * (the "Chamada" and the roster) and "Questões e gabarito". The active one is kept in `?aba=`, so a reload
 * or the way back from an attempt opens it again. An EXAM (018/US2) opens on "Chamada e prova" — the 016
 * checklist and room — and shows its duração, limite de inatividade, limite para iniciar and fechamento.
 * Since US5 its room is the exam monitor (`ExamRoomPanel`), still shown once the exam is closed or
 * cancelled so the holds stay decidable, and "Liberar resultado" waits for every decision (FR-024).
 */
export function ActivityDetail({
  classId,
  activityId,
  canApply,
  canRelease = false,
  canTakeAttendance = false,
  canDecideHolds = false,
  initialTab,
}: ActivityDetailProps) {
  const query = useActivity(classId, activityId);
  const actions = useActivityActions(classId, activityId);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Without `?aba=`, the activity's own first tab once it is loaded.
  const [chosenTab, setTab] = useState<ActivityTab | undefined>(initialTab);

  const changeTab = (value: string) => {
    if (!isActivityTab(value)) return;
    setTab(value);
    const url = new URL(window.location.href);
    url.searchParams.set("aba", value);
    window.history.replaceState(window.history.state, "", url);
  };

  if (query.isError) return <p role="alert">{messageForError(query.error)}</p>;
  if (!query.data) {
    return (
      <div aria-busy="true">
        <span className="sr-only">Carregando a atividade…</span>
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  const activity = query.data;
  const isExercise = activity.type === "EXERCISE";
  const tab = chosenTab ?? (activity.type === "EXAM" ? "alunos" : "informacoes");

  const conflict = async () => {
    await actions.reload();
    setNotice(VERSION_CONFLICT_NOTICE);
  };
  const run = async (action: () => Promise<unknown>, done: string) => {
    setNotice(null);
    setError(null);
    try {
      await action();
      setNotice(done);
    } catch (caught) {
      setError(messageForError(caught));
    }
  };
  const save = async (values: ActivityEditValues) => {
    setNotice(null);
    setError(null);
    try {
      await actions.update.mutateAsync(toUpdateActivityRequest(values, activity));
      setNotice("Alterações salvas.");
    } catch (caught) {
      if (!isActivityVersionConflict(caught)) throw caught;
      await conflict();
    }
  };

  return (
    <section aria-labelledby="atividade-titulo" className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 id="atividade-titulo" className="m-0 text-h2">
          {activity.title}
        </h2>
        {error ? (
          <p role="alert" className="m-0 text-danger-text">
            {error}
          </p>
        ) : null}
        <p role="status" className={notice ? "m-0" : "sr-only"}>
          {notice ?? ""}
        </p>
        <ActivitySituation status={activity.status} phase={activity.phase} />
        <WorkOptionBadges activity={activity} />
        {acceptsLateLegacy(activity.latePolicy) ? <Badge variant="warning">{LEGACY_LATE_BADGE}</Badge> : null}
        {activity.attendance ? <p className="m-0">{attendanceSummary(activity.attendance)}</p> : null}
        <div className="flex flex-wrap gap-2">
          {canApply ? <LifecycleActions activity={activity} actions={actions} run={run} /> : null}
          {/* An Exercício scores points as soon as they are known: there is no result to release (013 K14). */}
          {canRelease && !isExercise ? <ReleaseAction activity={activity} actions={actions} run={run} /> : null}
        </div>
      </div>

      <Tabs value={tab} onValueChange={changeTab} className="gap-6">
        <TabsList aria-label="Seções da atividade">
          {Object.entries(ACTIVITY_TABS).map(([value, label]) => (
            <TabsTrigger key={value} value={value}>
              {value === "questoes" && activity.homework
                ? HOMEWORK_TAB
                : value !== "alunos"
                ? label
                : activity.type === "EXAM"
                  ? ATTENDANCE_AND_EXAM
                  : activity.releaseMode === "PRESENT_ONLY"
                    ? ATTENDANCE_AND_STUDENTS
                    : label}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="informacoes" className="flex flex-col gap-6">
          <dl className="m-0 grid gap-2">
            <Item term="Tipo">{ACTIVITY_TYPE_LABELS[activity.type]}</Item>
            {activity.type === "HOMEWORK" ? <Item term="Entregas">
                {activity.deliveredCount ?? 0} de {activity.counts.enrolled}
              </Item> : null}
            {/* 032: a work and an exam show their period; an exercise only its publication. */}
            {activity.deadline ? (
              <Item term="Período">{formatPeriod(activity.publishAt, activity.deadline)}</Item>
            ) : (
              <Item term="Publicação">{formatLongDateTime(activity.publishAt)}</Item>
            )}
            {activity.exam ? (
              <>
                <Item term="Duração">{activity.exam.durationMinutes} min</Item>
                <Item term="Limite de inatividade">{activity.exam.inactivityLimitSeconds} s</Item>
              </>
            ) : null}
            {activity.totalGrade ? <Item term="Nota total">{formatGrade(activity.totalGrade)}</Item> : null}
            {activity.possiblePoints !== null ? <Item term="Pontos possíveis">{formatPoints(activity.possiblePoints)}</Item> : null}
            {activity.outOfScopeTopicCount > 0 ? (
              <Item term="Tópicos ainda não concluídos, confirmados ao aplicar">{activity.outOfScopeTopicCount}</Item>
            ) : null}
            {activity.instructions ? <Item term="Instruções">{activity.instructions}</Item> : null}
            {isExercise ? null : (
              <Item term="Resultado">
                {activity.resultReleasedAt ? `Liberado em ${formatLongDateTime(activity.resultReleasedAt)}` : "Ainda não liberado"}
              </Item>
            )}
          </dl>
          {canApply && activity.status === "ACTIVE" ? (
            // Keyed by version: a save or another tab's change loads the activity again.
            <ActivityEditForm key={activity.version} activity={activity} onSave={save} />
          ) : null}
        </TabsContent>

        <TabsContent value="alunos" className="flex flex-col gap-6">
          {/* 016: the attendance releases the work to each student marked present (FR-003). */}
          {canTakeAttendance && activity.type !== "EXAM" && activity.releaseMode === "PRESENT_ONLY" && activity.status === "ACTIVE" ? (
            <AttendanceTab classId={classId} activityId={activity.id} />
          ) : null}
          {/* 018: the exam's room is its monitor, with the decisions on a hold even after the close. */}
          {canTakeAttendance && activity.type === "EXAM" ? (
            activity.status === "ACTIVE" ? (
              <AttendanceTab
                classId={classId}
                activityId={activity.id}
                item="EXAM"
                renderRoom={() => <ExamRoomPanel classId={classId} activityId={activity.id} canDecide={canDecideHolds} active />}
              />
            ) : (
              <section aria-labelledby="prova-sala-titulo" className="flex flex-col gap-2">
                <h3 id="prova-sala-titulo" className="m-0 text-h3">
                  {EXAM_ROOM_TITLE}
                </h3>
                <ExamRoomPanel classId={classId} activityId={activity.id} canDecide={canDecideHolds} active={false} />
              </section>
            )
          ) : null}
          <Roster classId={classId} activity={activity} />
        </TabsContent>

        <TabsContent value="questoes">
          {activity.homework ? <HomeworkContent homework={activity.homework} totalGrade={activity.totalGrade} /> : <ActivityQuestions questions={activity.questions} />}
        </TabsContent>
      </Tabs>
    </section>
  );
}

function LifecycleActions({
  activity,
  actions,
  run,
}: {
  activity: TeacherActivity;
  actions: ReturnType<typeof useActivityActions>;
  run: (action: () => Promise<unknown>, done: string) => Promise<void>;
}) {
  if (activity.status === "CANCELLED") return null;
  return (
    <>
      {activity.status === "ACTIVE" ? (
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button type="button" variant="secondary">
              <Lock aria-hidden="true" />
              Encerrar atividade
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Encerrar esta atividade?</AlertDialogTitle>
              <AlertDialogDescription>
                {activity.type === "EXERCISE"
                  ? "Os alunos não poderão mais praticar nem concluir estes exercícios. Os pontos já ganhos continuam valendo."
                  : "Os alunos não poderão mais salvar respostas nem entregar, mesmo antes do prazo. As entregas feitas continuam com você."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Voltar</AlertDialogCancel>
              <AlertDialogAction onClick={() => void run(actions.close.mutateAsync, "Atividade encerrada.")}>
                Encerrar atividade
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button type="button" variant="danger">
            <Ban aria-hidden="true" />
            Cancelar atividade
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancelar esta atividade?</AlertDialogTitle>
            <AlertDialogDescription>
              Ela deixa de aparecer para os alunos e não pode ser reaberta. As entregas já feitas ficam guardadas.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction variant="danger" onClick={() => void run(actions.cancel.mutateAsync, "Atividade cancelada.")}>
              Cancelar atividade
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/**
 * "Liberar resultado" (FR-006): the whole activity at once; the confirmation says how many
 * submissions are still pending and that they appear to their students once graded.
 */
function ReleaseAction({
  activity,
  actions,
  run,
}: {
  activity: TeacherActivity;
  actions: ReturnType<typeof useActivityActions>;
  run: (action: () => Promise<unknown>, done: string) => Promise<void>;
}) {
  if (activity.status === "CANCELLED" || activity.resultReleasedAt !== null) return null;
  const pending = activity.counts.pendingGrading;
  // 018/FR-024: an exam's result waits for every decision on a hold.
  const pendingDecisions = activity.exam?.pendingDecisions ?? 0;
  if (pendingDecisions > 0) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" disabled aria-describedby="decisoes-pendentes">
          <Send aria-hidden="true" />
          Liberar resultado
        </Button>
        <span id="decisoes-pendentes" className="text-body-sm text-text-secondary">
          {pendingDecisionsLabel(pendingDecisions)}
        </span>
      </div>
    );
  }
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="secondary">
          <Send aria-hidden="true" />
          Liberar resultado
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Liberar o resultado desta atividade?</AlertDialogTitle>
          <AlertDialogDescription>
            Os alunos com a correção completa passam a ver a nota e o feedback.{" "}
            {pending === 0
              ? "Todas as entregas estão corrigidas."
              : pending === 1
                ? "1 entrega ainda tem correção pendente e aparecerá para o aluno assim que for corrigida."
                : `${pending} entregas ainda têm correção pendente e aparecerão para os alunos assim que forem corrigidas.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Voltar</AlertDialogCancel>
          <AlertDialogAction onClick={() => void run(actions.release.mutateAsync, "Resultado liberado.")}>Liberar resultado</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ActivityEditForm({ activity, onSave }: { activity: TeacherActivity; onSave: (values: ActivityEditValues) => Promise<void> }) {
  const { errors, setErrors, onInvalid, errorFor } = useErrorSummary<ActivityEditValues>(EDIT_FIELD_IDS);
  const { register, handleSubmit, formState, control } = useForm<ActivityEditValues>({
    shouldFocusError: false,
    resolver: zodResolver(ActivityEditSchema, { error: activityFormMessages }),
    defaultValues: activityEditDefaults(activity),
  });
  const scheduled = activity.phase === "SCHEDULED";
  const endEdit = endEditOf(activity);
  const withOptions = hasWorkOptions(activity.type);
  const availability = useHelpAvailability(withOptions);
  const withCodeExecution = mayAllowCodeExecution(activity);
  const runner = useCodeRunnerAvailability(withCodeExecution);
  const groupFormat = useWatch({ control, name: "groupFormat" });

  const onSubmit = handleSubmit(async (values) => {
    setErrors([]);
    try {
      await onSave(values);
    } catch (caught) {
      const code = apiErrorCode(caught);
      setErrors([{ fieldId: code ? FIELD_OF_CODE[code] : undefined, message: messageForError(caught) }]);
    }
  }, onInvalid);

  return (
    <form
      noValidate
      aria-label="Editar atividade"
      className="max-w-160"
      onSubmit={(event) => (formState.isSubmitting ? event.preventDefault() : void onSubmit(event))}
    >
      <h3 className="m-0 mb-4 text-h3">Editar atividade</h3>
      <ErrorSummary errors={errors} title="Não foi possível salvar" />
      <Field id={EDIT_FIELD_IDS.title} label="Título" required autoComplete="off" error={errorFor(EDIT_FIELD_IDS.title)} {...register("title")} />
      <TextareaField
        id={EDIT_FIELD_IDS.instructions}
        label="Instruções"
        hint="Opcional."
        error={errorFor(EDIT_FIELD_IDS.instructions)}
        {...register("instructions")}
      />
      <Field
        id={EDIT_FIELD_IDS.publishAt}
        type="datetime-local"
        label="Data e hora da publicação"
        hint={scheduled ? "Muda enquanto a atividade estiver agendada." : "A atividade já foi publicada."}
        readOnly={!scheduled}
        error={errorFor(EDIT_FIELD_IDS.publishAt)}
        {...register("publishAt")}
      />
      {/* 032/FR-012: no late policy; a scheduled exam's end moves with its start, a published one's only later. */}
      {endEdit === "NONE" ? null : (
        <Field
          id={EDIT_FIELD_IDS.deadline}
          type="datetime-local"
          label={activity.type === "ASSIGNMENT" || activity.type === "HOMEWORK" ? CHANGE_WORK_END : endEdit === "EXTEND" ? EXTEND_END : "Término"}
          hint={endEdit === "EXTEND" ? EXTEND_END_HINT : undefined}
          min={endEdit === "EXTEND" && activity.deadline ? isoToLocal(activity.deadline) : undefined}
          required
          error={errorFor(EDIT_FIELD_IDS.deadline)}
          {...register("deadline")}
        />
      )}
      {mayChooseGroup(activity) ? (
        <GroupFormatField
          idPrefix="editar"
          format={register("groupFormat")}
          size={register("groupSize")}
          inGroup={groupFormat === "GROUP"}
          locked={activityStarted(activity)}
          error={errorFor(EDIT_FIELD_IDS.groupSize)}
        />
      ) : null}
      {withOptions ? (
        <WorkOptionsFieldset
          idPrefix="editar"
          controlled={register("controlled")}
          aiHelp={register("aiHelp")}
          helpUnavailable={availability.isPending ? HELP_CHECK_PENDING : helpUnavailableText(availability.data)}
          aiHelpOn={activity.aiHelp.allowance > 0}
          locked={activityStarted(activity)}
          codeExecution={withCodeExecution ? { box: register("codeExecution"), runnerDown: runner.isError || runner.data?.available === false } : null}
        />
      ) : null}
      <SubmitButton pending={formState.isSubmitting} pendingLabel="Salvando…">
        Salvar alterações
      </SubmitButton>
    </form>
  );
}

/**
 * Each student's situation, in words (FR-006), with a link to the attempt of those who started. A
 * Trabalho shows the submission and the grade; an Exercício the points of attempt 1 and the answers
 * waiting for the teacher's mark (013 contracts/web-ui.md), never a grade. A work that takes
 * attendance (016/FR-019) adds the time of the presence and the room exits; "Ausente" is a status
 * of its own, never "Não entregou".
 */
function Roster({ classId, activity }: { classId: string; activity: TeacherActivity }) {
  const exercise = activity.exerciseCounts;
  // 015/US4: the controlled mode's counts (a CONTROLLED work) and the helps used (help on), per student.
  const controlled = !exercise && activity.executionMode === "CONTROLLED";
  const withHelp = !exercise && activity.aiHelp.allowance > 0;
  const withAttendance = activity.releaseMode === "PRESENT_ONLY";
  const summary = useIntegritySummary(classId, activity.id, controlled);
  const recordsOf = (studentUserId: string) => summary.data?.items.find((item) => item.studentUserId === studentUserId);
  return (
    <section aria-labelledby="alunos-titulo" className="flex flex-col gap-2">
      <h3 id="alunos-titulo" className="m-0 text-h3">
        Alunos
      </h3>
      <p className="m-0">
        {exercise
          ? `Concluíram: ${exercise.completed} de ${activity.counts.enrolled}`
          : `Entregas: ${activity.counts.submitted + activity.counts.submittedLate} de ${activity.counts.enrolled}`}
      </p>
      {activity.roster.length === 0 ? (
        <p className="m-0">Nenhum aluno matriculado nesta turma.</p>
      ) : (
        <Table>
          <TableCaption>Situação de cada aluno nesta atividade.</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Aluno</TableHead>
              <TableHead scope="col">Situação</TableHead>
              {exercise ? (
                <>
                  <TableHead scope="col">Pontos</TableHead>
                  <TableHead scope="col">Aguardando correção</TableHead>
                </>
              ) : (
                <>
                  <TableHead scope="col">Entregue em</TableHead>
                  <TableHead scope="col">Nota</TableHead>
                </>
              )}
              {controlled ? (
                <>
                  <TableHead scope="col">Saídas da tela</TableHead>
                  <TableHead scope="col">Quedas de conexão</TableHead>
                  <TableHead scope="col">Copiar/colar bloqueados</TableHead>
                </>
              ) : null}
              {withHelp ? <TableHead scope="col">Ajudas</TableHead> : null}
              {withAttendance ? (
                <>
                  <TableHead scope="col">{PRESENCE_COLUMN}</TableHead>
                  <TableHead scope="col">{PAUSES_COLUMN}</TableHead>
                </>
              ) : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {/* 023/FR-020: one line per attempt; a group's line is its leader's, "Ana e mais 2 — Em grupo". */}
            {rosterLines(activity.roster).map((entry) => (
              <TableRow key={entry.studentUserId}>
                <TableCell>
                  {entry.attemptId ? (
                    <Link href={`/turmas/${classId}/atividades/${activity.id}/tentativas/${entry.attemptId}`}>
                      {entry.group ? <GroupLabel participants={entry.participants} /> : entry.name}
                    </Link>
                  ) : (
                    entry.name
                  )}
                  {entry.enrollment === "REMOVED" ? " (removido da turma)" : ""}
                </TableCell>
                <TableCell>{ROSTER_STATUS_LABELS[entry.status]}</TableCell>
                {exercise ? (
                  <>
                    <TableCell>{formatPoints(entry.pointsEarned ?? 0)}</TableCell>
                    <TableCell>{entry.pendingMarks ? entry.pendingMarks : "—"}</TableCell>
                  </>
                ) : (
                  <>
                    <TableCell>{entry.submittedAt ? formatLongDateTime(entry.submittedAt) : "—"}</TableCell>
                    <TableCell>
                      {entry.grade === null ? "—" : entry.gradePartial ? "Correção pendente" : formatGrade(entry.grade)}
                    </TableCell>
                  </>
                )}
                {controlled ? <IntegrityCells records={recordsOf(entry.studentUserId)} /> : null}
                {withHelp ? <TableCell>{entry.aiHelpUsed === null ? "—" : helpsUsedLabel(entry.aiHelpUsed, activity.aiHelp.allowance)}</TableCell> : null}
                {withAttendance ? (
                  <>
                    <TableCell>{entry.markedAt ? <time dateTime={entry.markedAt}>{formatTime(entry.markedAt)}</time> : "—"}</TableCell>
                    <TableCell>{pausesText(entry)}</TableCell>
                  </>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

/** "2 (7 min fora)", with "Fora da sala" while one is open; "—" for a student never marked (016/FR-019). */
function pausesText({ markedAt, pauses }: Pick<RosterEntry, "markedAt" | "pauses">): string {
  if (pauses.count === 0) return markedAt ? "0" : "—";
  return `${pauses.count} (${formatDuration(pauses.secondsAway)} fora)${pauses.open ? ` · ${OUT_OF_ROOM}` : ""}`;
}

/** A student's records in the roster (FR-024): counts with the time away or offline; "—" before the start. */
function IntegrityCells({ records }: { records: IntegritySummary | undefined }) {
  if (!records) {
    return (
      <>
        <TableCell>—</TableCell>
        <TableCell>—</TableCell>
        <TableCell>—</TableCell>
      </>
    );
  }
  return (
    <>
      <TableCell>
        {records.screenExits > 0 ? `${records.screenExits} (${formatDuration(records.timeAwaySeconds)} fora)` : "0"}
        {records.fullscreenUnavailable ? " · Tela cheia indisponível" : ""}
      </TableCell>
      <TableCell>{records.disconnections > 0 ? `${records.disconnections} (${formatDuration(records.offlineSeconds)})` : "0"}</TableCell>
      <TableCell>{records.clipboardBlocks}</TableCell>
    </>
  );
}

function Item({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-label text-text-secondary">{term}</dt>
      <dd className="m-0 whitespace-pre-wrap">{children}</dd>
    </div>
  );
}
