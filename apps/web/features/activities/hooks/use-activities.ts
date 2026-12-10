"use client";

import type {
  ActivitySource,
  CreateActivityRequest,
  GradeSubmissionRequest,
  MarkExerciseResultsRequest,
  TeacherActivity,
  TeacherAttempt,
  UpdateActivityRequest,
  WorkDeliveryKind,
} from "@repo/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { activitiesApi, activitySourcesApi, attemptsApi, isActivityVersionConflict, isSubmissionVersionConflict } from "../api/activities";

export { isActivityVersionConflict, isSubmissionVersionConflict };

/** Query keys: `["activities", classId, …]`. */
export const activitiesKeys = {
  all: ["activities"] as const,
  class: (classId: string) => [...activitiesKeys.all, classId] as const,
  detail: (classId: string, activityId: string) => [...activitiesKeys.class(classId), activityId] as const,
  attempt: (classId: string, activityId: string, attemptId: string) =>
    [...activitiesKeys.detail(classId, activityId), "attempts", attemptId] as const,
  works: (subjectId: string, deliveryKind: WorkDeliveryKind) => ["activities", "sources", "works", subjectId, deliveryKind] as const,
  exams: (subjectId: string) => ["activities", "sources", "exams", subjectId] as const,
  helpAvailability: ["activities", "help-availability"] as const,
  integritySummary: (classId: string, activityId: string) => [...activitiesKeys.detail(classId, activityId), "integrity"] as const,
  attemptIntegrity: (classId: string, activityId: string, attemptId: string) =>
    [...activitiesKeys.attempt(classId, activityId, attemptId), "integrity"] as const,
  attemptHelp: (classId: string, activityId: string, attemptId: string) => [...activitiesKeys.attempt(classId, activityId, attemptId), "help"] as const,
  attemptGroup: (classId: string, activityId: string, attemptId: string) => [...activitiesKeys.attempt(classId, activityId, attemptId), "group"] as const,
  exercises: (query: string) => ["activities", "sources", "exercises", query] as const,
};

export const useClassActivities = (classId: string) =>
  useQuery({ queryKey: activitiesKeys.class(classId), queryFn: () => activitiesApi.list(classId) });

export const useActivity = (classId: string, activityId: string) =>
  useQuery({ queryKey: activitiesKeys.detail(classId, activityId), queryFn: () => activitiesApi.get(classId, activityId) });

/** The approved works of the class's subject (none without a subject). */
export const useApprovedWorks = (subjectId: string | null, deliveryKind: WorkDeliveryKind = "QUESTIONS") =>
  useQuery({
    queryKey: activitiesKeys.works(subjectId ?? "", deliveryKind),
    queryFn: () => activitySourcesApi.works(subjectId!, deliveryKind),
    enabled: subjectId !== null,
  });

/** 018: the approved exams of the class's subject, asked only once "Prova" is chosen. */
export const useApprovedExams = (subjectId: string | null, enabled: boolean) =>
  useQuery({
    queryKey: activitiesKeys.exams(subjectId ?? ""),
    queryFn: () => activitySourcesApi.exams(subjectId!),
    enabled: enabled && subjectId !== null,
  });

export const useApprovedExercises = (query: string) =>
  useQuery({ queryKey: activitiesKeys.exercises(query), queryFn: () => activitySourcesApi.exercises(query) });

/** Whether the AI help can be turned on (015/FR-004); asked only by a Trabalho's forms. */
export const useHelpAvailability = (enabled: boolean) =>
  useQuery({ queryKey: activitiesKeys.helpAvailability, queryFn: () => activitiesApi.helpAvailability(), enabled });

export const useScopeCheck = (classId: string) =>
  useMutation({ mutationFn: (source: ActivitySource) => activitiesApi.scopeCheck(classId, source) });

/** After a write: the returned activity is cached and the class's list is stale. */
function useAfterChange(classId: string) {
  const queryClient = useQueryClient();
  return async (activity: TeacherActivity) => {
    queryClient.setQueryData(activitiesKeys.detail(classId, activity.id), activity);
    await queryClient.invalidateQueries({ queryKey: activitiesKeys.class(classId), exact: true });
  };
}

export function useCreateActivity(classId: string) {
  const afterChange = useAfterChange(classId);
  return useMutation({ mutationFn: (body: CreateActivityRequest) => activitiesApi.create(classId, body), onSuccess: afterChange });
}

/** Edit (with the version read), close, cancel and release; `reload` reads the activity again after a conflict. */
export function useActivityActions(classId: string, activityId: string) {
  const queryClient = useQueryClient();
  const afterChange = useAfterChange(classId);
  return {
    update: useMutation({
      mutationFn: (body: UpdateActivityRequest) => activitiesApi.update(classId, activityId, body),
      onSuccess: afterChange,
    }),
    close: useMutation({ mutationFn: () => activitiesApi.close(classId, activityId), onSuccess: afterChange }),
    cancel: useMutation({ mutationFn: () => activitiesApi.cancel(classId, activityId), onSuccess: afterChange }),
    release: useMutation({ mutationFn: () => activitiesApi.release(classId, activityId), onSuccess: afterChange }),
    reload: () => queryClient.invalidateQueries({ queryKey: activitiesKeys.detail(classId, activityId) }),
  };
}

export const useAttempt = (classId: string, activityId: string, attemptId: string) =>
  useQuery({
    queryKey: activitiesKeys.attempt(classId, activityId, attemptId),
    queryFn: () => attemptsApi.get(classId, activityId, attemptId),
  });

/**
 * Grade, accept and mark one attempt: the returned attempt is cached and the activity (roster, counts)
 * is stale; `reload` reads the attempt again after a version conflict.
 */
export function useAttemptActions(classId: string, activityId: string, attemptId: string) {
  const queryClient = useQueryClient();
  const afterChange = async (attempt: TeacherAttempt) => {
    queryClient.setQueryData(activitiesKeys.attempt(classId, activityId, attemptId), attempt);
    await queryClient.invalidateQueries({ queryKey: activitiesKeys.detail(classId, activityId), exact: true });
    await queryClient.invalidateQueries({ queryKey: activitiesKeys.class(classId), exact: true });
  };
  return {
    grade: useMutation({
      mutationFn: (body: GradeSubmissionRequest) => attemptsApi.grade(classId, activityId, attemptId, body),
      onSuccess: afterChange,
    }),
    accept: useMutation({ mutationFn: () => attemptsApi.accept(classId, activityId, attemptId), onSuccess: afterChange }),
    mark: useMutation({
      mutationFn: (body: MarkExerciseResultsRequest) => attemptsApi.mark(classId, activityId, attemptId, body),
      onSuccess: afterChange,
    }),
    reload: () => queryClient.invalidateQueries({ queryKey: activitiesKeys.attempt(classId, activityId, attemptId) }),
  };
}

/** 015/US4: the controlled mode's counts of each student, for the roster (only a CONTROLLED work asks). */
export const useIntegritySummary = (classId: string, activityId: string, enabled: boolean) =>
  useQuery({
    queryKey: activitiesKeys.integritySummary(classId, activityId),
    queryFn: () => activitiesApi.integritySummary(classId, activityId),
    enabled,
  });

/** 015/US4: one attempt's timeline (CONTROLLED). */
export const useAttemptIntegrity = (classId: string, activityId: string, attemptId: string, enabled: boolean) =>
  useQuery({
    queryKey: activitiesKeys.attemptIntegrity(classId, activityId, attemptId),
    queryFn: () => attemptsApi.integrity(classId, activityId, attemptId),
    enabled,
  });

/** 015/US4: one attempt's requests of AI help (a work with the help on). */
export const useAttemptHelp = (classId: string, activityId: string, attemptId: string, enabled: boolean) =>
  useQuery({
    queryKey: activitiesKeys.attemptHelp(classId, activityId, attemptId),
    queryFn: () => attemptsApi.help(classId, activityId, attemptId),
    enabled,
  });

/** 023/US6: a group attempt's facts (the attempt says whether it is a group's). */
export const useAttemptGroup = (classId: string, activityId: string, attemptId: string, enabled: boolean) =>
  useQuery({
    queryKey: activitiesKeys.attemptGroup(classId, activityId, attemptId),
    queryFn: () => attemptsApi.group(classId, activityId, attemptId),
    enabled,
  });
