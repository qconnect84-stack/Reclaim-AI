import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';

const budgets = new AsyncLocalStorage<{ deadline: number }>();

export function remainingAiBudgetMs(): number {
  const context = budgets.getStore();
  return context ? Math.max(0, Math.floor(context.deadline - performance.now())) : Infinity;
}

export function withAiRequestBudget<T>(budgetMs: number, fn: () => T): T {
  const parent = budgets.getStore();
  const deadline = Math.min(parent?.deadline ?? Infinity, performance.now() + Math.max(0, budgetMs));
  return budgets.run({ deadline }, fn);
}