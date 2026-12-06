/** The question fields answer handling reads. Web and mobile question types both fit it. */
export interface PendingUserInputQuestion {
  readonly id: string;
  readonly options: ReadonlyArray<{ readonly label: string; readonly value?: string | undefined }>;
  readonly multiSelect?: boolean | undefined;
  readonly minSelections?: number | undefined;
  readonly allowCustomAnswer?: boolean | undefined;
  readonly initialAnswer?: string | undefined;
  readonly required?: boolean | undefined;
}

export interface PendingUserInputDraftAnswer {
  readonly selectedOptionValues?: ReadonlyArray<string>;
  readonly customAnswer?: string;
  readonly attachmentCount?: number;
  readonly attachmentsBlocked?: boolean;
}

export type PendingUserInputAnswer = string | ReadonlyArray<string>;

function normalizeDraftAnswer(value: string | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

// Provider option values stay exact, including whitespace. Only options without a value match by label.
function resolvePendingUserInputOptionValue(
  question: PendingUserInputQuestion,
  value: string,
): string | null {
  if (question.options.some((option) => option.value === value)) {
    return value;
  }

  const label = value.trim();
  return label.length > 0 &&
    question.options.some((option) => option.value === undefined && option.label.trim() === label)
    ? label
    : null;
}

/** The draft's selections that name an offered option, deduplicated, in selection order. */
export function normalizeSelectedOptionValues(
  question: PendingUserInputQuestion,
  value: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> {
  if (!Array.isArray(value)) {
    return [];
  }

  return Array.from(
    new Set(
      value
        .map((entry) => resolvePendingUserInputOptionValue(question, entry))
        .filter((entry): entry is string => entry !== null),
    ),
  );
}

/** Fixed-choice native fields cannot encode a second value as text. */
export function canSelectMultiplePendingUserInputOptions(
  question: PendingUserInputQuestion,
): boolean {
  return question.multiSelect === true || question.allowCustomAnswer !== false;
}

/** The answer to submit for one question, or null while it is unanswered. */
export function resolvePendingUserInputAnswer(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
): PendingUserInputAnswer | null {
  if (draft?.attachmentsBlocked) return null;
  // Text or attachments cannot stand in for a required minimum of checked options.
  const selectionsRequired =
    question.multiSelect === true &&
    question.required === true &&
    question.minSelections !== undefined;
  const customAnswer =
    question.allowCustomAnswer === false
      ? null
      : question.initialAnswer !== undefined
        ? (draft?.customAnswer ?? null)
        : normalizeDraftAnswer(draft?.customAnswer);
  const selected = normalizeSelectedOptionValues(question, draft?.selectedOptionValues);
  if (selectionsRequired && selected.length < (question.minSelections ?? 1)) return null;
  const first = selected[0];
  if (first !== undefined) {
    const values =
      customAnswer === null || customAnswer.length === 0 ? selected : [...selected, customAnswer];
    if (question.multiSelect) return values;
    return canSelectMultiplePendingUserInputOptions(question) ? values.join("\n") : first;
  }
  if (customAnswer !== null) return customAnswer;
  if (
    (question.required === false && question.options.length === 0) ||
    (question.allowCustomAnswer !== false && (draft?.attachmentCount ?? 0) > 0)
  ) {
    return "";
  }
  // Native multi-select treats an empty list as "none of these" unless a choice is required.
  return question.multiSelect && !question.required ? [] : null;
}

export function setPendingUserInputCustomAnswer(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
  customAnswer: string,
): PendingUserInputDraftAnswer {
  if (question.allowCustomAnswer === false) {
    return draft ?? {};
  }

  return { ...draft, customAnswer };
}

export function isPendingUserInputOptionSelected(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
  optionValue: string,
): boolean {
  const resolvedOptionValue = resolvePendingUserInputOptionValue(question, optionValue);
  return (
    resolvedOptionValue !== null &&
    normalizeSelectedOptionValues(question, draft?.selectedOptionValues).includes(
      resolvedOptionValue,
    )
  );
}

/** Toggles an offered option. An unknown option returns the same draft. */
export function togglePendingUserInputOptionSelection(
  question: PendingUserInputQuestion,
  draft: PendingUserInputDraftAnswer | undefined,
  optionValue: string,
): PendingUserInputDraftAnswer {
  const resolvedOptionValue = resolvePendingUserInputOptionValue(question, optionValue);
  if (resolvedOptionValue === null) {
    return draft ?? {};
  }

  const selected = normalizeSelectedOptionValues(question, draft?.selectedOptionValues);
  const selectedOptionValues = selected.includes(resolvedOptionValue)
    ? selected.filter((value) => value !== resolvedOptionValue)
    : canSelectMultiplePendingUserInputOptions(question)
      ? [...selected, resolvedOptionValue]
      : [resolvedOptionValue];

  return { ...draft, selectedOptionValues };
}

/**
 * The answers to submit keyed by question id, or null while a question still needs one.
 * An optional choice left unanswered is skipped: it gets no entry.
 */
export function buildPendingUserInputAnswers(
  questions: ReadonlyArray<PendingUserInputQuestion>,
  draftAnswers: Record<string, PendingUserInputDraftAnswer>,
): Record<string, PendingUserInputAnswer> | null {
  const entries: Array<[string, PendingUserInputAnswer]> = [];

  for (const question of questions) {
    const draft = draftAnswers[question.id];
    const answer = resolvePendingUserInputAnswer(question, draft);
    if (answer === null) {
      if (question.required === false && !draft?.attachmentsBlocked) continue;
      return null;
    }
    entries.push([question.id, answer]);
  }

  return Object.fromEntries(entries);
}
