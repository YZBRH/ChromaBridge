// step-types.ts — re-export shared constants to keep single source of truth
export { STEP_TYPES } from 'chromabridge-shared';
export type StepTypeConst =
  (typeof import('chromabridge-shared'))['STEP_TYPES'][keyof (typeof import('chromabridge-shared'))['STEP_TYPES']];
