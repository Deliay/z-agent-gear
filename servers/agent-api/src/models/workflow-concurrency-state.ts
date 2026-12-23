import mongoose from 'mongoose';

export const WORKFLOW_CONCURRENCY_STATE_CONTROLLER_UNIQUE_INDEX = {
  name: 'workflow_concurrency_state_controller_unique',
  keys: { controllerId: 1 },
  options: { unique: true },
} as const;

const workflowConcurrencyStateSchema = new mongoose.Schema(
  {
    controllerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Controller',
      required: true,
    },
    nextQueueSeq: { type: Number, default: 0 },
  },
  { timestamps: true, collection: 'workflowconcurrencystates' },
);

workflowConcurrencyStateSchema.index(
  WORKFLOW_CONCURRENCY_STATE_CONTROLLER_UNIQUE_INDEX.keys,
  {
    name: WORKFLOW_CONCURRENCY_STATE_CONTROLLER_UNIQUE_INDEX.name,
    unique: true,
  },
);

export const WorkflowConcurrencyState = mongoose.model(
  'WorkflowConcurrencyState',
  workflowConcurrencyStateSchema,
);
export type IWorkflowConcurrencyState = mongoose.InferSchemaType<typeof workflowConcurrencyStateSchema>;
