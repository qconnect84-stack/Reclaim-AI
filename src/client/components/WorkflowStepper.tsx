import { CheckCircle2, CircleDot, Clock, SkipForward, AlertTriangle } from 'lucide-react';
import { WORKFLOW_STAGES } from '../../shared/constants.js';
import type { WorkflowTraceStep } from '../../shared/schemas.js';

interface WorkflowStepperProps {
  trace: WorkflowTraceStep[] | null;
  isProcessing?: boolean;
  title?: string;
}

export function WorkflowStepper({ trace, isProcessing = false, title }: WorkflowStepperProps) {
  const byStage = new Map((trace ?? []).map((s) => [s.stage, s]));

  return (
    <section className="card" aria-labelledby="workflow-stepper-heading">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
        <h2 id="workflow-stepper-heading" style={{ margin: 0, fontSize: '1.05rem' }}>
          {title || 'Multi-Agent Architecture & Activity Timeline'}
        </h2>
        <span
          className={`badge ${isProcessing ? 'badge-info' : trace ? 'badge-found' : 'badge-neutral'}`}
          role="status"
          aria-live="polite"
        >
          {isProcessing ? 'Agents Running' : trace ? 'Audit Recorded' : 'Standby'}
        </span>
      </div>

      <ol className="workflow-list">
        {WORKFLOW_STAGES.map((stage) => {
          const step = byStage.get(stage.key);
          const status = step?.status ?? (isProcessing && stage.stepNumber <= 2 ? 'running' : 'pending');

          return (
            <li key={stage.key} className={`workflow-step ${status}`}>
              <span className="step-index" aria-hidden="true">
                {stage.stepNumber}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '0.5rem',
                    flexWrap: 'wrap',
                  }}
                >
                  <strong style={{ fontSize: '0.9rem' }}>{stage.label}</strong>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.25rem',
                      fontSize: '0.76rem',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      color: '#334155',
                    }}
                  >
                    {status === 'completed' && <CheckCircle2 size={14} aria-hidden="true" />}
                    {status === 'running' && <CircleDot size={14} aria-hidden="true" />}
                    {status === 'pending' && <Clock size={14} aria-hidden="true" />}
                    {status === 'skipped' && <SkipForward size={14} aria-hidden="true" />}
                    {status === 'failed' && <AlertTriangle size={14} aria-hidden="true" />}
                    {status}
                  </span>
                </div>
                <p style={{ margin: '0.2rem 0 0', fontSize: '0.82rem', color: '#334155' }}>
                  {step?.summary ?? stage.description}
                </p>
                {step && step.toolsInvoked.length > 0 && (
                  <div aria-label="Tools invoked">
                    {step.toolsInvoked.map((tool, idx) => (
                      <span key={`${tool}-${idx}`} className="tool-chip">
                        {tool}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
