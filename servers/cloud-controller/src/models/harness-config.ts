import mongoose from 'mongoose';

/** 只读镜像（admin-api 唯一写方；cloud-controller 仅合并装配 Harness 运行规格）。 */
const harnessConfigSchema = new mongoose.Schema(
  {
    harnessKey: { type: String, required: true, trim: true },
    compactCommand: { type: String, required: true, trim: true },
    tuiAttachCommand: { type: [String], default: [] },
  },
  { collection: 'harnessconfigs', timestamps: true, autoIndex: false },
);

export const HarnessConfig = mongoose.model('HarnessConfig', harnessConfigSchema);
export type IHarnessConfig = mongoose.InferSchemaType<typeof harnessConfigSchema>;
