/**
 * Навигация по шагам harness в открытом AI-чате
 * (`Ctrl/Cmd+Shift+Alt+↑/↓` → выбор предыдущего/следующего блока рассуждений
 * или действия harness в хронологическом порядке).
 */
export const HARNESS_STEP_EVENT = 'dev-brain:harness-step';

/** Селектор элементов-шагов harness в ленте AI-сессии. */
export const HARNESS_STEP_SELECTOR = '[data-harness-step]';

export type HarnessStepDirection = 'prev' | 'next';

export function reasoningHarnessStepKey(scope: string, index: number): string {
  return `${scope}:reasoning:${index}`;
}

export function actionHarnessStepKey(actionId: string): string {
  return `action:${actionId}`;
}
